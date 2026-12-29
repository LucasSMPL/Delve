//! Sending requests. The UI resolves auth, params and content type into a
//! plain request; this only puts it on the wire and measures it.

use base64::Engine;
use futures_util::StreamExt;
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, CONTENT_TYPE, USER_AGENT},
    multipart, redirect, Client, Method,
};
use serde::{Deserialize, Serialize};
use std::{
    error::Error,
    time::{Duration, Instant},
};

/// Text beyond this stays in Rust; the viewer gets the start and can save the rest.
const PREVIEW: usize = 5 * 1024 * 1024;
const IMAGE_PREVIEW: usize = 15 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireRequest {
    pub method: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    pub body: WireBody,
    pub follow_redirects: bool,
    pub verify_tls: bool,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum WireBody {
    None,
    Text { text: String },
    Multipart { fields: Vec<Field> },
}

#[derive(Deserialize)]
pub struct Field {
    name: String,
    value: String,
    #[serde(default)]
    file: bool,
}

#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct WireResponse {
    pub status: u16,
    pub status_text: String,
    pub version: String,
    pub url: String,
    pub headers: Vec<(String, String)>,
    /// None when the body isn't text.
    pub text: Option<String>,
    pub truncated: bool,
    /// data: URL, for images.
    pub image: Option<String>,
    pub size: usize,
    pub first_byte_ms: f64,
    pub total_ms: f64,
}

#[derive(Serialize, Debug)]
pub struct Failure {
    pub title: String,
    pub detail: String,
}

impl Failure {
    pub fn new(title: &str, detail: impl ToString) -> Self {
        Failure { title: title.into(), detail: detail.to_string() }
    }
}

impl From<reqwest::Error> for Failure {
    fn from(e: reqwest::Error) -> Self {
        // The outer message only repeats the URL; the cause is at the bottom.
        let mut chain = vec![];
        let mut src = e.source();
        while let Some(s) = src {
            chain.push(s.to_string());
            src = s.source();
        }
        let all = chain.join(": ").to_lowercase();
        let detail = chain.last().cloned().unwrap_or_else(|| e.to_string());
        let title = if e.is_builder() {
            "That request isn't valid"
        } else if e.is_timeout() {
            "Timed out while connecting"
        } else if e.is_redirect() {
            "Too many redirects"
        } else if all.contains("dns") || all.contains("lookup address") {
            "Couldn't find that host"
        } else if all.contains("certificate") {
            "The server's certificate isn't trusted"
        } else if all.contains("refused") {
            "Nothing is listening there"
        } else if e.is_connect() {
            "Couldn't connect"
        } else {
            "The connection failed"
        };
        Failure::new(title, detail)
    }
}

fn client(req: &WireRequest) -> Result<Client, Failure> {
    let policy = if req.follow_redirects { redirect::Policy::limited(10) } else { redirect::Policy::none() };
    Ok(Client::builder()
        .redirect(policy)
        .tls_danger_accept_invalid_certs(!req.verify_tls)
        .connect_timeout(Duration::from_secs(30))
        .build()?)
}

async fn form(fields: &[Field]) -> Result<multipart::Form, Failure> {
    let mut form = multipart::Form::new();
    for f in fields {
        form = if f.file {
            let bytes =
                tokio::fs::read(&f.value).await.map_err(|e| Failure::new("Couldn't read a file to upload", format!("{}: {e}", f.value)))?;
            let name = f.value.rsplit('/').next().unwrap_or("file").to_string();
            form.part(f.name.clone(), multipart::Part::bytes(bytes).file_name(name))
        } else {
            form.text(f.name.clone(), f.value.clone())
        };
    }
    Ok(form)
}

pub async fn send(req: WireRequest) -> Result<(WireResponse, Vec<u8>), Failure> {
    let method = Method::from_bytes(req.method.as_bytes()).map_err(|_| Failure::new("That method isn't valid", &req.method))?;
    let mut headers = HeaderMap::new();
    for (k, v) in &req.headers {
        let name =
            HeaderName::from_bytes(k.trim().as_bytes()).map_err(|_| Failure::new("A header name isn't valid", format!("\"{k}\"")))?;
        let value = HeaderValue::from_bytes(v.trim().as_bytes())
            .map_err(|_| Failure::new("A header value isn't valid", format!("Check the value of {k}")))?;
        headers.append(name, value);
    }
    if !headers.contains_key(USER_AGENT) {
        headers.insert(USER_AGENT, HeaderValue::from_static(concat!("Delve/", env!("CARGO_PKG_VERSION"))));
    }
    let client = client(&req)?;
    let mut b = client.request(method, &req.url);
    match &req.body {
        WireBody::None => {}
        WireBody::Text { text } => b = b.body(text.clone()),
        WireBody::Multipart { fields } => {
            // Only the multipart encoder knows the boundary.
            headers.remove(CONTENT_TYPE);
            b = b.multipart(form(fields).await?);
        }
    }

    let started = Instant::now();
    let res = b.headers(headers).send().await?;
    let first_byte_ms = started.elapsed().as_secs_f64() * 1000.0;
    let status = res.status();
    let version = format!("{:?}", res.version());
    let url = res.url().to_string();
    let headers: Vec<(String, String)> =
        res.headers().iter().map(|(k, v)| (k.to_string(), String::from_utf8_lossy(v.as_bytes()).into_owned())).collect();
    let mime = res.headers().get(CONTENT_TYPE).and_then(|v| v.to_str().ok()).unwrap_or("").to_lowercase();

    let mut bytes = Vec::new();
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        bytes.extend_from_slice(&chunk?);
    }
    let total_ms = started.elapsed().as_secs_f64() * 1000.0;

    let image = (mime.starts_with("image/") && !mime.contains("svg") && bytes.len() <= IMAGE_PREVIEW).then(|| {
        let kind = mime.split(';').next().unwrap_or("image/png").trim();
        format!("data:{kind};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes))
    });
    let (text, truncated) = if image.is_some() { (None, false) } else { decode(&bytes, &mime) };
    Ok((
        WireResponse {
            status: status.as_u16(),
            status_text: status.canonical_reason().unwrap_or("").into(),
            version,
            url,
            headers,
            text,
            truncated,
            image,
            size: bytes.len(),
            first_byte_ms,
            total_ms,
        },
        bytes,
    ))
}

/// Far beyond any real API spec.
const MAX_FILE: usize = 50 * 1024 * 1024;

#[derive(Serialize, Debug)]
pub struct Fetched {
    pub status: u16,
    /// Where it ended up after redirects.
    pub url: String,
    pub text: String,
}

/// Download a file to import. `header` is what the user gave to get past a login.
pub async fn fetch(url: &str, header: Option<(String, String)>, verify_tls: bool) -> Result<Fetched, Failure> {
    // reqwest only drops the standard credentials when it's sent to another host, so stop there instead.
    let secret = header.is_some();
    let policy = redirect::Policy::custom(move |a| {
        let moved = a.previous().first().is_some_and(|first| first.origin() != a.url().origin());
        if a.previous().len() > 10 {
            a.error("too many redirects")
        } else if secret && moved {
            a.stop()
        } else {
            a.follow()
        }
    });
    let client = Client::builder()
        .user_agent(concat!("Delve/", env!("CARGO_PKG_VERSION")))
        .redirect(policy)
        .tls_danger_accept_invalid_certs(!verify_tls)
        .connect_timeout(Duration::from_secs(15))
        .timeout(Duration::from_secs(60))
        .build()?;
    let mut req = client.get(url).header("accept", "application/json, application/yaml, */*;q=0.8");
    if let Some((name, value)) = header {
        req = req.header(name, value);
    }
    let mut res = req.send().await?;
    let (status, url) = (res.status().as_u16(), res.url().to_string());
    let mut bytes = Vec::new();
    while let Some(chunk) = res.chunk().await? {
        bytes.extend_from_slice(&chunk);
        if bytes.len() > MAX_FILE {
            return Err(Failure::new("That file is too large to import", "The limit is 50 MB."));
        }
    }
    Ok(Fetched { status, url, text: String::from_utf8_lossy(&bytes).into_owned() })
}

fn decode(bytes: &[u8], mime: &str) -> (Option<String>, bool) {
    let truncated = bytes.len() > PREVIEW;
    let head = &bytes[..bytes.len().min(PREVIEW)];
    match std::str::from_utf8(head) {
        Ok(s) => return (Some(s.into()), truncated),
        // Cut in the middle of a character by the preview limit.
        Err(e) if truncated && e.error_len().is_none() => return (Some(String::from_utf8_lossy(&head[..e.valid_up_to()]).into()), true),
        Err(_) => {}
    }
    let charset = mime.split("charset=").nth(1).map(|c| c.split(';').next().unwrap_or("").trim_matches(['"', ' ']));
    let textual = charset.is_some() || ["text/", "json", "xml", "javascript"].iter().any(|t| mime.contains(t));
    if !textual {
        return (None, false);
    }
    let enc = charset.and_then(|c| encoding_rs::Encoding::for_label(c.as_bytes())).unwrap_or(encoding_rs::WINDOWS_1252);
    (Some(enc.decode(head).0.into_owned()), truncated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Serves one canned response and returns the raw request it got.
    async fn serve(reply: &'static [u8]) -> (String, tokio::task::JoinHandle<String>) {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/x?a=1", l.local_addr().unwrap());
        let h = tokio::spawn(async move {
            let (mut s, _) = l.accept().await.unwrap();
            let mut buf = vec![0; 65536];
            let mut got = String::new();
            // Bodies may arrive in a second packet.
            while let Ok(Ok(n)) = tokio::time::timeout(Duration::from_millis(200), s.read(&mut buf)).await {
                if n == 0 {
                    break;
                }
                got.push_str(&String::from_utf8_lossy(&buf[..n]));
            }
            s.write_all(reply).await.unwrap();
            got
        });
        (url, h)
    }

    fn wire(url: String, body: WireBody) -> WireRequest {
        WireRequest {
            method: "POST".into(),
            url,
            headers: vec![("X-Test".into(), "yes".into()), ("Content-Type".into(), "application/json".into())],
            body,
            follow_redirects: true,
            verify_tls: true,
        }
    }

    #[tokio::test]
    async fn sends_and_reads() {
        let (url, h) = serve(b"HTTP/1.1 422 Unprocessable Entity\r\ncontent-type: application/json\r\ncontent-length: 11\r\nx-a: 1\r\nx-a: 2\r\n\r\n{\"ok\":true}").await;
        let (r, raw) = send(wire(url, WireBody::Text { text: "{\"n\":1}".into() })).await.unwrap();
        assert_eq!((r.status, r.status_text.as_str(), r.size), (422, "Unprocessable Entity", 11));
        assert_eq!(r.text.as_deref(), Some("{\"ok\":true}"));
        assert_eq!(r.headers.iter().filter(|(k, _)| k == "x-a").count(), 2);
        assert_eq!(raw.len(), 11);
        let got = h.await.unwrap();
        assert!(got.starts_with("POST /x?a=1 HTTP/1.1"), "{got}");
        assert!(got.contains("x-test: yes") && got.contains("user-agent: Delve/") && got.ends_with("{\"n\":1}"), "{got}");
        assert_eq!(got.matches("content-type").count(), 1);
    }

    #[tokio::test]
    async fn multipart_sets_its_own_boundary() {
        let f = tempfile::NamedTempFile::new().unwrap();
        std::fs::write(f.path(), "file body").unwrap();
        let (url, h) = serve(b"HTTP/1.1 204 No Content\r\n\r\n").await;
        let fields = vec![
            Field { name: "a".into(), value: "b".into(), file: false },
            Field { name: "f".into(), value: f.path().to_string_lossy().into(), file: true },
        ];
        send(wire(url, WireBody::Multipart { fields })).await.unwrap();
        let got = h.await.unwrap();
        assert!(got.contains("multipart/form-data; boundary=") && got.contains("file body"), "{got}");
        assert!(!got.contains("application/json"), "{got}");
    }

    #[tokio::test]
    async fn failures_are_readable() {
        let l = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let port = l.local_addr().unwrap().port();
        drop(l);
        let e = send(wire(format!("http://127.0.0.1:{port}"), WireBody::None)).await.unwrap_err();
        assert_eq!(e.title, "Nothing is listening there");
        let e = send(wire("not a url".into(), WireBody::None)).await.unwrap_err();
        assert_eq!(e.title, "That request isn't valid");
    }

    #[tokio::test]
    async fn fetches_files_and_keeps_tokens_on_their_host() {
        let token = || Some(("X-Api-Key".to_string(), "abc".to_string()));
        let (url, h) = serve(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}").await;
        let r = fetch(&url, token(), true).await.unwrap();
        assert_eq!((r.status, r.text.as_str(), r.url.as_str()), (200, "{}", url.as_str()));
        assert!(h.await.unwrap().contains("x-api-key: abc"));

        for secret in [false, true] {
            let (other, h) = serve(b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\n{}").await;
            let reply = format!("HTTP/1.1 302 Found\r\nlocation: {other}\r\ncontent-length: 0\r\n\r\n");
            let (url, _h) = serve(Box::leak(reply.into_boxed_str()).as_bytes()).await;
            let r = fetch(&url, token().filter(|_| secret), true).await.unwrap();
            assert_eq!((r.status, h.is_finished()), if secret { (302, false) } else { (200, r.status == 200 && h.is_finished()) });
        }
    }

    #[test]
    fn decoding() {
        assert_eq!(decode(b"caf\xe9", "text/plain; charset=iso-8859-1").0.as_deref(), Some("café"));
        assert_eq!(decode(b"\x00\xff\xfe\x80", "application/octet-stream").0, None);
        let big = "é".repeat(PREVIEW);
        let (t, cut) = decode(&big.as_bytes()[1..].iter().copied().skip(1).collect::<Vec<_>>(), "");
        assert!(cut && t.unwrap().chars().all(|c| c == 'é'));
    }
}
