//! Sending requests. The UI resolves auth, params and content type into a
//! plain request; this only puts it on the wire and measures it.

use crate::digest::{Challenge, Login};
use base64::Engine;
use futures_util::StreamExt;
use reqwest::{
    header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, CONTENT_TYPE, USER_AGENT, WWW_AUTHENTICATE},
    multipart, redirect, Client, Method, Response, StatusCode, Url,
};
use serde::{Deserialize, Serialize};
use std::{
    error::Error,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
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
    /// Answers a Digest challenge. Every other kind of auth is already in the headers or the URL.
    #[serde(default)]
    pub digest: Option<Login>,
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

/// `became_get` is set when a redirect drops the method and body.
fn client(req: &WireRequest, became_get: Arc<AtomicBool>) -> Result<Client, Failure> {
    let post = req.method == "POST";
    let limit = redirect::Policy::limited(10);
    let policy = redirect::Policy::custom(move |a| {
        let status = a.status();
        if status == StatusCode::SEE_OTHER || (post && matches!(status, StatusCode::MOVED_PERMANENTLY | StatusCode::FOUND)) {
            became_get.store(true, Ordering::Relaxed);
        }
        limit.redirect(a)
    });
    let policy = if req.follow_redirects { policy } else { redirect::Policy::none() };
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

/// Send, and send again if the server answers with a Digest challenge.
async fn exchange(req: &WireRequest, mut method: Method, mut headers: HeaderMap) -> Result<Response, Failure> {
    let became_get = Arc::new(AtomicBool::new(false));
    let client = client(req, became_get.clone())?;
    let mut url = req.url.clone();
    let mut answered: Option<Url> = None;
    // A redirect to another page, or a nonce that ran out, takes another round.
    for _ in 0..5 {
        let mut b = client.request(method.clone(), &url);
        if !became_get.load(Ordering::Relaxed) {
            match &req.body {
                WireBody::None => {}
                WireBody::Text { text } => b = b.body(text.clone()),
                WireBody::Multipart { fields } => b = b.multipart(form(fields).await?),
            }
        }
        let res = b.headers(headers.clone()).send().await?;
        let Some(login) = req.digest.as_ref().filter(|_| res.status() == StatusCode::UNAUTHORIZED) else { return Ok(res) };
        let at = res.url().clone();
        // The password is only for the server it was written for, not for one it redirects to.
        if Url::parse(&req.url).map(|u| u.origin()) != Ok(at.origin()) {
            return Ok(res);
        }
        let asked = res.headers().get_all(WWW_AUTHENTICATE).iter().filter_map(|v| v.to_str().ok());
        let Some(challenge) = Challenge::find(asked) else { return Ok(res) };
        if answered.as_ref() == Some(&at) && !challenge.stale() {
            return Ok(res);
        }
        if became_get.load(Ordering::Relaxed) && method != Method::HEAD {
            method = Method::GET;
            headers.remove(CONTENT_TYPE);
        }
        let uri = at.query().map_or_else(|| at.path().to_string(), |q| format!("{}?{q}", at.path()));
        let answer = HeaderValue::from_bytes(challenge.answer(login, method.as_str(), &uri).as_bytes())
            .map_err(|_| Failure::new("That username can't be sent", "It has a character that isn't allowed in a header."))?;
        headers.insert(AUTHORIZATION, answer);
        url = at.to_string();
        answered = Some(at);
    }
    Err(Failure::new("The server keeps asking to sign in", "It sent a new Digest challenge every time Delve answered one."))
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
    if matches!(req.body, WireBody::Multipart { .. }) {
        // Only the multipart encoder knows the boundary.
        headers.remove(CONTENT_TYPE);
    }

    let started = Instant::now();
    let res = exchange(&req, method, headers).await?;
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
            digest: None,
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

    /// Answers one connection per reply, and returns the raw requests.
    async fn script(replies: Vec<&str>) -> (String, tokio::task::JoinHandle<Vec<String>>) {
        let l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", l.local_addr().unwrap());
        let replies: Vec<String> =
            replies.iter().map(|r| format!("HTTP/1.1 {r}\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")).collect();
        let h = tokio::spawn(async move {
            let mut got = vec![];
            for reply in replies {
                let Ok(Ok((mut s, _))) = tokio::time::timeout(Duration::from_secs(1), l.accept()).await else { break };
                let (mut buf, mut text) = (vec![0; 65536], String::new());
                while let Ok(Ok(n @ 1..)) = tokio::time::timeout(Duration::from_millis(100), s.read(&mut buf)).await {
                    text.push_str(&String::from_utf8_lossy(&buf[..n]));
                }
                s.write_all(reply.as_bytes()).await.unwrap();
                got.push(text);
            }
            got
        });
        (url, h)
    }

    fn digest(url: String) -> WireRequest {
        let login = Login { username: "me".into(), password: "pw".into() };
        WireRequest { digest: Some(login), ..wire(url, WireBody::Text { text: "{\"n\":1}".into() }) }
    }

    const ASK: &str =
        "401 Unauthorized\r\nwww-authenticate: Basic realm=\"r\"\r\nwww-authenticate: Digest realm=\"r\", nonce=\"n1\", qop=\"auth\"";

    #[tokio::test]
    async fn digest_answers_the_challenge() {
        let (url, h) = script(vec![ASK, "200 OK"]).await;
        let (r, _) = send(digest(format!("{url}/a%20b?x=1"))).await.unwrap();
        let got = h.await.unwrap();
        assert_eq!((r.status, got.len()), (200, 2));
        assert!(!got[0].contains("authorization:"), "{}", got[0]);
        assert!(got[1].contains("authorization: Digest username=\"me\"") && got[1].contains("uri=\"/a%20b?x=1\""), "{}", got[1]);
        assert!(got.iter().all(|g| g.starts_with("POST ") && g.ends_with("{\"n\":1}")), "{got:?}");

        // A wrong password is the server's answer to show, but an old nonce is worth another try.
        let (url, h) = script(vec![ASK, ASK, "200 OK"]).await;
        assert_eq!(send(digest(url)).await.unwrap().0.status, 401);
        assert_eq!(h.await.unwrap().len(), 2);
        let stale = format!("{ASK}, stale=true");
        let (url, h) = script(vec![ASK, &stale, "200 OK"]).await;
        assert_eq!(send(digest(url)).await.unwrap().0.status, 200);
        assert_eq!(h.await.unwrap().len(), 3);
        let (url, _h) = script(vec![&stale; 9]).await;
        assert_eq!(send(digest(url)).await.unwrap_err().title, "The server keeps asking to sign in");
    }

    #[tokio::test]
    async fn digest_follows_redirects_but_stays_on_its_server() {
        // Redirected before and after signing in. A 302 turns POST into GET, and a 307 doesn't.
        for (moved, method) in [("302 Found", "GET"), ("307 Temporary Redirect", "POST")] {
            let (to_b, to_c) = (format!("{moved}\r\nlocation: /b"), "307 Temporary Redirect\r\nlocation: /c");
            let (url, h) = script(vec![&to_b, ASK, to_c, ASK, "200 OK"]).await;
            let (r, _) = send(digest(format!("{url}/a"))).await.unwrap();
            let got = h.await.unwrap();
            assert_eq!((r.status, r.url, got.len()), (200, format!("{url}/c"), 5));
            assert!(got[2].starts_with(&format!("{method} /b ")) && got[2].contains("uri=\"/b\""), "{}", got[2]);
            assert!(got[4].starts_with(&format!("{method} /c ")) && got[4].contains("uri=\"/c\""), "{}", got[4]);
            assert_eq!((got[4].contains("{\"n\":1}"), got[4].contains("content-type")), (method == "POST", method == "POST"));
        }
        let (other, h) = script(vec![ASK, "200 OK"]).await;
        let (url, _h) = script(vec![&format!("307 Temporary Redirect\r\nlocation: {other}/")]).await;
        assert_eq!(send(digest(url)).await.unwrap().0.status, 401);
        let got = h.await.unwrap();
        assert!(got.len() == 1 && !got[0].contains("authorization"), "{got:?}");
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
