//! A project's icon, taken from the website behind its API.

use base64::Engine;
use reqwest::{redirect, Client, Url};
use std::{cmp::Reverse, net::IpAddr, time::Duration};

pub const MAX_ICON: usize = 200 * 1024;
const MAX_PAGE: usize = 1024 * 1024;
/// Smaller ones are blurry on a Retina screen.
const MIN_SIZE: u32 = 32;

/// Names that can only be local are never contacted.
fn is_public(host: &str) -> bool {
    let local = ["localhost", "local", "internal", "intranet", "lan", "home", "corp", "test", "example", "invalid", "arpa"];
    let bare = host.trim_matches(['[', ']']);
    host.split_once('.').is_some() && bare.parse::<IpAddr>().is_err() && !local.contains(&host.rsplit('.').next().unwrap_or(""))
}

fn is_ok(url: &Url) -> bool {
    url.scheme() == "https" && url.host_str().is_some_and(is_public)
}

/// The host itself, then the sites above it: api.shop.co.uk, shop.co.uk.
fn sites(host: &str) -> Vec<String> {
    let parts: Vec<&str> = host.split('.').collect();
    let n = parts.len();
    // Country domains like co.uk belong to nobody in particular.
    let shared = n > 2 && parts[n - 1].len() == 2 && ["co", "com", "org", "net", "gov", "ac", "edu"].contains(&parts[n - 2]);
    let keep = if shared { 3 } else { 2 };
    let mut out: Vec<String> = (0..=n.saturating_sub(keep)).map(|i| parts[i..].join(".")).collect();
    // Deep hosts: the first and the last few are the useful ones.
    if out.len() > 3 {
        out.drain(1..out.len() - 2);
    }
    out
}

/// The image's type and its size in pixels, from its first bytes.
fn sniff(b: &[u8]) -> Option<(&'static str, u32)> {
    if b.starts_with(b"\x89PNG") && b.len() > 24 {
        return Some(("image/png", u32::from_be_bytes([b[16], b[17], b[18], b[19]])));
    }
    if b.starts_with(&[0, 0, 1, 0]) && b.len() > 6 {
        let widths = b[6..].chunks_exact(16).take(b[4] as usize).map(|e| if e[0] == 0 { 256 } else { e[0] as u32 });
        return Some(("image/x-icon", widths.max()?));
    }
    if b.starts_with(b"\xff\xd8\xff") {
        return Some(("image/jpeg", MIN_SIZE));
    }
    if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") {
        return Some(("image/webp", MIN_SIZE));
    }
    let start = String::from_utf8_lossy(&b[..b.len().min(1000)]).to_lowercase();
    (start.contains("<svg") && !start.contains("<html")).then_some(("image/svg+xml", u32::MAX))
}

pub fn data_url(bytes: &[u8]) -> Option<String> {
    let (mime, _) = sniff(bytes)?;
    let mut bytes = std::borrow::Cow::from(bytes);
    if mime == "image/svg+xml" {
        // Delve is always dark, so settle on that version of logos that adapt.
        let svg = String::from_utf8_lossy(&bytes).replace("prefers-color-scheme: ", "prefers-color-scheme:");
        let svg = svg.replace("prefers-color-scheme:dark", "min-width:0").replace("prefers-color-scheme:light", "max-width:0");
        bytes = svg.into_bytes().into();
    }
    Some(format!("data:{mime};base64,{}", base64::engine::general_purpose::STANDARD.encode(&bytes)))
}

fn attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let at = lower.match_indices(name).map(|(i, _)| i).find(|&i| {
        lower[..i].ends_with(|c: char| c.is_whitespace() || c == '"' || c == '\'') && lower[i + name.len()..].trim_start().starts_with('=')
    })?;
    let v = tag[at + name.len()..].trim_start()[1..].trim_start();
    let end = match v.chars().next()? {
        q @ ('"' | '\'') => return Some(v[1..].split(q).next()?.replace("&amp;", "&")),
        _ => v.find(|c: char| c.is_whitespace()).unwrap_or(v.len()),
    };
    Some(v[..end].replace("&amp;", "&"))
}

/// Icons a page names, best first.
fn links(html: &str, page: &Url) -> Vec<Url> {
    let lower = html.to_ascii_lowercase();
    let mut found = vec![];
    for (i, _) in lower.match_indices("<link") {
        let tag = &html[i + 5..];
        let tag = tag[..tag.find('>').unwrap_or(tag.len())].trim_end_matches('/');
        let rel = attr(tag, "rel").unwrap_or_default().to_lowercase();
        let rank = if rel.split_whitespace().any(|r| r == "icon") {
            1
        } else if rel.starts_with("apple-touch-icon") {
            0
        } else {
            continue;
        };
        let Some(url) = attr(tag, "href").and_then(|h| page.join(&h).ok()) else { continue };
        let size = attr(tag, "sizes").and_then(|s| s.split(['x', 'X']).next()?.parse::<u32>().ok()).unwrap_or(0);
        let size = if url.path().ends_with(".svg") { u32::MAX } else { size };
        found.push((Reverse((rank, size)), url));
    }
    found.sort_by_key(|(k, _)| *k);
    found.into_iter().map(|(_, u)| u).filter(is_ok).collect()
}

/// None if nothing answered. Pages are cut off at `max`; the icon links are at the top.
async fn get(client: &Client, url: Url, max: usize) -> Option<(Url, bool, Vec<u8>)> {
    let mut res = client.get(url).send().await.ok()?;
    let (url, ok) = (res.url().clone(), res.status().is_success());
    let mut body = vec![];
    while let Ok(Some(chunk)) = res.chunk().await {
        body.extend_from_slice(&chunk);
        if body.len() > max {
            break;
        }
    }
    Some((url, ok, body))
}

/// The icon of the site behind `host`. An error means it's worth trying again later.
pub async fn find(host: &str) -> Result<Option<Vec<u8>>, String> {
    if !is_public(host) {
        return Ok(None);
    }
    let policy = redirect::Policy::custom(|a| if a.previous().len() < 6 && is_ok(a.url()) { a.follow() } else { a.stop() });
    let client = Client::builder()
        .user_agent("Mozilla/5.0 (compatible; Delve)")
        .redirect(policy)
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| e.to_string())?;
    let mut answered = false;
    for site in sites(host) {
        let Ok(home) = Url::parse(&format!("https://{site}/")) else { continue };
        let Some((page, _, html)) = get(&client, home.clone(), MAX_PAGE).await else { continue };
        answered = true;
        let mut icons = links(&String::from_utf8_lossy(&html), &page);
        icons.truncate(4);
        icons.extend(home.join("favicon.ico"));
        for url in icons {
            let Some((_, true, bytes)) = get(&client, url, MAX_ICON).await else { continue };
            if bytes.len() <= MAX_ICON && sniff(&bytes).is_some_and(|(_, size)| size >= MIN_SIZE) {
                return Ok(Some(bytes));
            }
        }
    }
    answered.then_some(None).ok_or(format!("Couldn't reach {host}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walks_up_to_the_main_site() {
        assert_eq!(sites("api.stripe.com"), ["api.stripe.com", "stripe.com"]);
        assert_eq!(sites("xyz.com"), ["xyz.com"]);
        assert_eq!(sites("api.shop.co.uk"), ["api.shop.co.uk", "shop.co.uk"]);
        assert_eq!(sites("a.b.c.d.e.com"), ["a.b.c.d.e.com", "d.e.com", "e.com"]);
        for local in ["localhost", "10.0.0.1", "[::1]", "printer.local", "api.corp", "db"] {
            assert!(!is_public(local), "{local}");
        }
        assert!(is_public("api.stripe.com"));
    }

    #[test]
    fn reads_icon_links() {
        let page = Url::parse("https://a.com/home/").unwrap();
        let html = r#"<LINK rel="stylesheet" href="x.css"><link rel=icon href=/s.png sizes=16x16><link href='b.png?a=1&amp;b=2' rel='shortcut icon' sizes='48x48'/>
            <link rel="apple-touch-icon" sizes="180x180" href="https://cdn.a.com/t.png"><link rel="icon" href="/i.svg"><link rel="mask-icon" href="/m.svg">
            <link rel="icon" data-href="/no.png" href="http://192.168.0.1/x.png"><link rel="icon" href="data:image/png;base64,AA"><link rel="icon"#;
        let got: Vec<String> = links(html, &page).iter().map(|u| u.to_string()).collect();
        assert_eq!(got, ["https://a.com/i.svg", "https://a.com/home/b.png?a=1&b=2", "https://a.com/s.png", "https://cdn.a.com/t.png"]);
    }

    #[test]
    fn knows_images_from_error_pages() {
        assert_eq!(sniff(b"<!doctype html><html><svg></svg>"), None);
        assert_eq!(sniff(b"<?xml version=\"1.0\"?><svg>").unwrap().0, "image/svg+xml");
        assert_eq!(sniff(&[&[0, 0, 1, 0, 2, 0][..], &[16; 16], &[48; 16]].concat()), Some(("image/x-icon", 48)));
        assert_eq!(sniff(b""), None);
    }

    /// Goes online: cargo test real_sites -- --ignored --nocapture
    #[test]
    #[ignore]
    fn real_sites() {
        let hosts =
            "api.stripe.com api.github.com api.openai.com api.anthropic.com api.linear.app api.notion.com slack.com api.twilio.com \
            api.sendgrid.com api.cloudflare.com api.vercel.com api.resend.com api.hubapi.com discord.com graph.microsoft.com api.x.ai \
            api.digitalocean.com api.spotify.com gmail.googleapis.com dummyjson.com nope.invalid-delve-host.com";
        let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().unwrap();
        let all: Vec<_> = hosts.split_whitespace().map(|h| (h, rt.spawn(find(h)))).collect();
        for (h, task) in all {
            let r = rt.block_on(task).unwrap();
            if let (Ok(Some(b)), Ok(dir)) = (&r, std::env::var("ICONS_TO")) {
                std::fs::write(format!("{dir}/{h}.txt"), data_url(b).unwrap()).unwrap();
            }
            println!("{h:24} {:?}", r.map(|b| b.map(|b| (sniff(&b).unwrap(), b.len()))));
        }
    }
}
