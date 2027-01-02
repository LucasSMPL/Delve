//! Digest Auth (RFC 7616, and the older RFC 2069). The server answers with a
//! challenge, and the same request is sent again with a hash that proves the password.

use md5::{Digest as _, Md5};
use sha2::{Sha256, Sha512_256};

#[derive(serde::Deserialize)]
pub struct Login {
    pub username: String,
    pub password: String,
}

/// What a server asked for, from its `WWW-Authenticate` headers.
pub struct Challenge {
    params: Vec<(String, String)>,
    hash: fn(&str) -> String,
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn hasher(algorithm: &str) -> Option<fn(&str) -> String> {
    Some(match algorithm.to_ascii_uppercase().trim_end_matches("-SESS") {
        "" | "MD5" => |s| hex(&Md5::digest(s)),
        "SHA-256" => |s| hex(&Sha256::digest(s)),
        "SHA-512-256" => |s| hex(&Sha512_256::digest(s)),
        _ => return None,
    })
}

/// Split on commas outside quotes.
fn parts(header: &str) -> Vec<&str> {
    let (mut out, mut start, mut quoted, mut escaped) = (vec![], 0, false, false);
    for (i, c) in header.char_indices() {
        match c {
            _ if escaped => escaped = false,
            '\\' if quoted => escaped = true,
            '"' => quoted = !quoted,
            ',' if !quoted => {
                out.push(header[start..i].trim());
                start = i + 1;
            }
            _ => {}
        }
    }
    out.push(header[start..].trim());
    out
}

fn unquote(v: &str) -> String {
    let Some(inner) = v.strip_prefix('"').map(|v| v.strip_suffix('"').unwrap_or(v)) else { return v.into() };
    let mut out = String::new();
    let mut chars = inner.chars();
    while let Some(c) = chars.next() {
        out.extend(if c == '\\' { chars.next() } else { Some(c) });
    }
    out
}

fn quote(v: &str) -> String {
    format!("\"{}\"", v.replace('\\', "\\\\").replace('"', "\\\""))
}

impl Challenge {
    /// The first one we can answer: servers list the one they like best first.
    pub fn find<'a>(headers: impl Iterator<Item = &'a str>) -> Option<Self> {
        let mut found: Vec<Vec<(String, String)>> = vec![];
        for header in headers {
            // One header can hold several challenges, of other kinds too: `Basic realm="a", Digest realm="b", nonce="c"`.
            let mut digest = false;
            for part in parts(header) {
                let (name, _) = part.split_once('=').unwrap_or((part, ""));
                let mut param = part;
                if let Some((scheme, rest)) =
                    name.trim_end().split_once(char::is_whitespace).map(|(s, _)| (s, part[s.len()..].trim_start()))
                {
                    digest = scheme.eq_ignore_ascii_case("digest");
                    param = rest;
                    if digest {
                        found.push(vec![]);
                    }
                } else if !part.contains('=') {
                    digest = false;
                }
                if let (true, Some((k, v)), Some(last)) = (digest, param.split_once('='), found.last_mut()) {
                    last.push((k.trim().to_ascii_lowercase(), unquote(v.trim())));
                }
            }
        }
        found.into_iter().find_map(|params| {
            let get = |k: &str| params.iter().find(|(n, _)| n == k).map(|(_, v)| v.as_str());
            get("nonce")?;
            let hash = hasher(get("algorithm").unwrap_or_default())?;
            // `auth-int` alone would need a hash of the body. Hardly anything asks for it.
            let can = get("qop").is_none_or(|q| q.trim().is_empty() || q.split(',').any(|q| q.trim().eq_ignore_ascii_case("auth")));
            can.then_some(Challenge { params, hash })
        })
    }

    fn get(&self, name: &str) -> Option<&str> {
        self.params.iter().find(|(n, _)| n == name).map(|(_, v)| v.as_str())
    }

    /// The server took the login but wants it hashed with a newer nonce.
    pub fn stale(&self) -> bool {
        self.get("stale").is_some_and(|s| s.eq_ignore_ascii_case("true"))
    }

    /// The `Authorization` header. `uri` is the path and query as sent.
    pub fn answer(&self, login: &Login, method: &str, uri: &str) -> String {
        let mut random = [0; 16];
        getrandom::fill(&mut random).expect("macOS always has random bytes");
        self.answer_with(login, method, uri, &hex(&random))
    }

    fn answer_with(&self, login: &Login, method: &str, uri: &str, cnonce: &str) -> String {
        let h = self.hash;
        let Login { username, password } = login;
        let (realm, nonce) = (self.get("realm").unwrap_or_default(), self.get("nonce").unwrap_or_default());
        let algorithm = self.get("algorithm");
        let session = algorithm.is_some_and(|a| a.to_ascii_lowercase().ends_with("-sess"));
        let qop = self.get("qop").is_some_and(|q| !q.trim().is_empty());

        let mut a1 = h(&format!("{username}:{realm}:{password}"));
        if session {
            a1 = h(&format!("{a1}:{nonce}:{cnonce}"));
        }
        let a2 = h(&format!("{method}:{uri}"));
        let response = h(&if qop { format!("{a1}:{nonce}:00000001:{cnonce}:auth:{a2}") } else { format!("{a1}:{nonce}:{a2}") });

        let hashed = self.get("userhash").is_some_and(|u| u.eq_ignore_ascii_case("true"));
        let user = if hashed { h(&format!("{username}:{realm}")) } else { username.clone() };
        let mut out = format!(
            "Digest username={}, realm={}, nonce={}, uri={}, response=\"{response}\"",
            quote(&user),
            quote(realm),
            quote(nonce),
            quote(uri)
        );
        if let Some(a) = algorithm {
            out += &format!(", algorithm={a}");
        }
        if let Some(o) = self.get("opaque") {
            out += &format!(", opaque={}", quote(o));
        }
        if qop {
            out += &format!(", qop=auth, nc=00000001, cnonce=\"{cnonce}\"");
        } else if session {
            out += &format!(", cnonce=\"{cnonce}\"");
        }
        if hashed {
            out += ", userhash=true";
        }
        out
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn login(username: &str, password: &str) -> Login {
        Login { username: username.into(), password: password.into() }
    }

    #[test]
    fn matches_the_examples_in_the_standards() {
        // RFC 2617 §3.5, then RFC 7616 §3.9.1.
        let c = Challenge::find(
            [r#"Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41""#].into_iter(),
        )
        .unwrap();
        let a = c.answer_with(&login("Mufasa", "Circle Of Life"), "GET", "/dir/index.html", "0a4f113b");
        assert!(
            a.contains(r#"response="6629fae49393a05397450978507c4ef1""#) && a.contains("opaque=\"5ccc069c") && !a.contains("algorithm"),
            "{a}"
        );

        for (algorithm, response) in
            [("MD5", "8ca523f5e9506fed4657c9700eebdbec"), ("SHA-256", "753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1")]
        {
            let h = format!(
                r#"Digest realm="http-auth@example.org", qop="auth, auth-int", algorithm={algorithm}, nonce="7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v", opaque="FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS""#
            );
            let a = Challenge::find([h.as_str()].into_iter()).unwrap().answer_with(
                &login("Mufasa", "Circle of Life"),
                "GET",
                "/dir/index.html",
                "f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ",
            );
            assert!(a.contains(&format!("response=\"{response}\"")) && a.contains(&format!("algorithm={algorithm},")), "{a}");
        }
    }

    #[test]
    fn finds_a_challenge_it_can_answer() {
        let find = |h: &[&str]| Challenge::find(h.iter().copied()).map(|c| c.get("nonce").unwrap().to_string());
        assert_eq!(
            find(&[r#"Basic realm="a, Digest nonce=x", digest Realm="b", NONCE = "n1", Bearer, nonce="no""#]).as_deref(),
            Some("n1")
        );
        assert_eq!(
            find(&["Negotiate", r#"Digest nonce="a", algorithm=FUTURE"#, r#"Digest nonce="b", algorithm="sha-256""#]).as_deref(),
            Some("b")
        );
        assert_eq!(find(&[r#"Digest nonce="a", algorithm=FUTURE, Digest nonce=b"#]).as_deref(), Some("b"));
        for none in [r#"Basic realm="a""#, "", "Digest", r#"Digest realm="a""#, r#"Digest nonce="a", qop="auth-int""#] {
            assert_eq!(find(&[none]), None, "{none}");
        }
    }

    #[test]
    fn quotes_are_escaped_but_not_hashed() {
        let c = Challenge::find([r#"Digest realm="a \"b\"", nonce="n""#].into_iter()).unwrap();
        let a = c.answer_with(&login(r#"d\u"#, "p"), "GET", "/", "c");
        let md5 = |s: &str| hex(&Md5::digest(s));
        let expected = md5(&format!("{}:n:{}", md5(r#"d\u:a "b":p"#), md5("GET:/")));
        assert!(a.starts_with(r#"Digest username="d\\u", realm="a \"b\"", "#) && a.contains(&expected) && !a.contains("cnonce"), "{a}");
    }
}
