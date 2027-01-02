import { describe, expect, it } from "vitest";
import { buildWire } from "./build";
import { LANGS, langOf, toCode } from "./code";
import { parseCurl, toCurl } from "./curl";
import { ago, formatJson } from "./format";
import { followLink, linkAt } from "./links";
import { siteOf } from "./site";
import { lookOf, nextLook } from "./look";
import { emptyAuth, emptyReq, row } from "./types";
import { fullUrl, withParams, withUrl } from "./url";

describe("url", () => {
  it("syncs both ways and keeps disabled rows", () => {
    let r = withUrl(emptyReq(), "https://a.co/x?q=a%20b&s=1#top");
    expect(r.params).toEqual([row("q", "a b"), row("s", "1")]);
    r = withParams(r, [r.params[0], { ...r.params[1], on: false }, row("t", "a&b=c")]);
    expect(r.url).toBe("https://a.co/x?q=a%20b&t=a%26b=c#top");
    r = withUrl(r, "https://a.co/x?q=z");
    expect(r.params).toEqual([row("q", "z"), row("s", "1", false)]);
  });
  it("leaves the typed URL alone and survives bad escapes", () => {
    expect(withUrl(emptyReq(), "a.co?x=%zz&flag").url).toBe("a.co?x=%zz&flag");
  });
  it("adds a scheme", () => {
    expect(fullUrl("localhost:3000/a")).toBe("http://localhost:3000/a");
    expect(fullUrl("api.github.com")).toBe("https://api.github.com");
    expect(fullUrl("http://x")).toBe("http://x");
  });
});

describe("build", () => {
  it("adds auth and content type, but a typed header wins", () => {
    const r = emptyReq({ method: "POST", url: "a.co", body: { type: "json", text: "{}", fields: [] }, auth: { ...emptyAuth(), type: "basic", username: "é", password: "p" } });
    expect(buildWire(r).headers).toEqual([["Authorization", "Basic w6k6cA=="], ["Content-Type", "application/json"]]);
    r.headers = [row("authorization", "X"), row("content-type", "application/vnd.api+json"), row("Off", "1", false)];
    expect(buildWire(r).headers).toEqual([["authorization", "X"], ["content-type", "application/vnd.api+json"]]);
  });
  it("puts an api key in the query", () => {
    const r = emptyReq({ url: "https://a.co/?x=1", auth: { ...emptyAuth(), type: "apikey", key: "k", value: "a b", in: "query" } });
    expect(buildWire(r).url).toBe("https://a.co/?x=1&k=a%20b");
  });
});

describe("digest", () => {
  const r = emptyReq({ url: "https://a.co/x", auth: { ...emptyAuth(), type: "digest", username: "me", password: "it's:1" } });
  it("is left for Rust to answer, unless a header was typed", () => {
    expect(buildWire(r)).toMatchObject({ headers: [], digest: { username: "me", password: "it's:1" } });
    expect(buildWire({ ...r, headers: [row("authorization", "X")] })).not.toHaveProperty("digest");
    expect(buildWire({ ...r, auth: { ...emptyAuth(), type: "digest" } })).not.toHaveProperty("digest");
  });
  it("round-trips through cURL, with the flags in any order", () => {
    expect(toCurl(buildWire(r))).toContain("--digest -u 'me:it'\\''s:1'");
    expect(parseCurl(toCurl(buildWire(r)))).toEqual(r);
    expect(parseCurl("curl -u me:p --digest a.co").auth).toMatchObject({ type: "digest", username: "me", password: "p" });
    expect(parseCurl("curl --digest a.co").auth.type).toBe("none");
  });
  it("is in every language", () => {
    for (const l of LANGS) expect(toCode(l.id, buildWire(r))).toMatch(/digest/i);
  });
});

describe("curl", () => {
  it("round-trips", () => {
    const r = emptyReq({ method: "PATCH", url: "https://a.co/x?a=1", params: [row("a", "1")], headers: [row("X-A", "it's"), row("Content-Type", "application/json")], body: { type: "json", text: '{"a":"it\'s\\n"}', fields: [] } });
    expect(parseCurl(toCurl(buildWire(r)))).toEqual(r);
  });
  it("round-trips multipart", () => {
    const r = emptyReq({ method: "POST", url: "https://a.co", body: { type: "multipart", text: "", fields: [row("a", "@b;type=x"), { ...row("f", "/tmp/a.png"), file: true }] } });
    expect(parseCurl(toCurl(buildWire(r)))).toEqual(r);
  });
  it("reads what browsers copy", () => {
    const r = parseCurl(`curl 'https://a.co/g' \\\n  -H 'accept: */*' \\\n  -b 'sid=1' \\\n  --data-raw $'{"q":"it\\'s \\u0041"}' --compressed --insecure`);
    expect(r.method).toBe("POST");
    expect(r.body).toEqual({ type: "json", text: `{"q":"it's A"}`, fields: [] });
    expect(r.headers).toEqual([row("accept", "*/*"), row("Cookie", "sid=1")]);
  });
  it("handles short flags, forms and -G", () => {
    const r = parseCurl(`curl -sSXPUT https://api.stripe.com/v1 -u sk_test: -d a=1 -d "b=x y" -o out.json`);
    expect(r).toMatchObject({ method: "PUT", url: "https://api.stripe.com/v1", auth: { type: "basic", username: "sk_test" } });
    expect(r.body.fields).toEqual([row("a", "1"), row("b", "x y")]);
    expect(parseCurl("curl -G a.co --data-urlencode 'q=a b'").url).toBe("a.co?q=a%20b");
    expect(parseCurl("curl -I a.co | head").method).toBe("HEAD");
  });
  it("explains what's wrong", () => {
    expect(() => parseCurl("curl 'https://a")).toThrow(/quote/);
    expect(() => parseCurl("curl -v")).toThrow(/no URL/);
  });
});

describe("formatJson", () => {
  it("keeps values byte for byte", () => {
    expect(formatJson('{"id":12345678901234567890,"f":1.0,"e":[],"s":"a, {b}\\"","n":[1,{"x":null}]}')).toBe(
      '{\n  "id": 12345678901234567890,\n  "f": 1.0,\n  "e": [],\n  "s": "a, {b}\\"",\n  "n": [\n    1,\n    {\n      "x": null\n    }\n  ]\n}',
    );
    expect(formatJson("<html>")).toBeNull();
    expect(formatJson(" 42 ")).toBe("42");
  });
});

it("says how long ago", () => {
  const h = 3600e3;
  expect([0, 5 * 60e3, 2 * h, 30 * h, 72 * h].map((d) => ago(1e12, 1e12 + d))).toEqual(["just now", "5m ago", "2h ago", "yesterday", "3 days ago"]);
});

describe("siteOf", () => {
  const p = (...urls: string[]): any => ({ kind: "folder", id: "p", name: "p", children: [{ kind: "folder", id: "p/f", name: "f", children: urls.map((url, i) => ({ kind: "request", id: `p/f/${i}`, name: "r", request: emptyReq({ url }) })) }] });
  it("picks the host most requests use, whatever the path", () => {
    expect(siteOf(p("https://xyz.com/api/v1/users/{id}"))).toBe("xyz.com");
    expect(siteOf(p("https://auth.a.com/token", "https://api.b.com/1", "api.b.com:8443/2?u=x.com"))).toBe("api.b.com");
  });
  it("ignores local and unfinished URLs", () => {
    expect(siteOf(p("localhost:3000/a", "http://127.0.0.1/b", "https://nas.local/", "http://[::1]/", "{{base}}/x", "", "db/x"))).toBeNull();
    expect(siteOf(p("localhost:3000/a", "localhost:3000/b", "https://api.b.com/1"))).toBe("api.b.com");
  });
});

describe("nextLook", () => {
  it("prefers the least used color, and copes with unknown ones", () => {
    const p = (color?: string) => ({ kind: "folder" as const, id: "x", name: "x", children: [], color });
    expect(nextLook([]).color).toBe("green");
    expect(nextLook([p("green"), p("pink"), p()], [{ icon: "box", color: "blue" }]).color).toBe("red");
    expect(lookOf(p("nope"))).toEqual({ icon: "site", color: "gray" });
    expect(nextLook([]).icon).toBe("site");
  });
});

describe("code", () => {
  const json = (text: string) => buildWire(emptyReq({ method: "POST", url: "https://a.co/x", body: { type: "json", text, fields: [] }, auth: { ...emptyAuth(), type: "bearer", token: "t" } }));
  it("writes JSON bodies as code", () => {
    expect(toCode("python", json('{"a":true,"b":[null]}'))).toBe(
      'import requests\n\nresponse = requests.post(\n    "https://a.co/x",\n    headers={\n        "Authorization": "Bearer t",\n    },\n    json={\n        "a": True,\n        "b": [\n            None,\n        ],\n    },\n)\nprint(response.status_code, response.text)\n',
    );
    expect(toCode("javascript", json('{"a":1}'))).toContain('body: JSON.stringify({\n    "a": 1\n  }),');
  });
  it("keeps the text when code would change a value", () => {
    for (const t of ['{"id":12345678901234567890}', '{"a":1,"a":2}', '{"a":1.0}', '{"__proto__":{}}', "null", "{oops"]) {
      expect(toCode("javascript", json(t))).toContain(`body: ${JSON.stringify(t)}`);
      expect(toCode("python", json(t))).toContain(`data=${JSON.stringify(t)}`);
    }
  });
  it("picks quotes that hold the text", () => {
    expect(toCode("go", json('{"a":"`"}'))).toContain('"{\\"a\\":\\"`\\"}"');
    expect(toCode("rust", json('"#'))).toContain('r##""#"##');
  });
  it("falls back to cURL for an unknown language", () => expect(langOf("cobol").id).toBe("curl"));
});

describe("links", () => {
  const at = (s: string) => linkAt(s, s.indexOf("http") + 3);
  it("reads links as responses write them", () => {
    expect(at('"u": "https:\\/\\/a.co\\/x?a=1\\u0026b=2",')).toBe("https://a.co/x?a=1&b=2");
    expect(at('"https://api.github.com/r/commits{/sha}{?page,per}"')).toBe("https://api.github.com/r/commits");
    expect(at('"https://a.co/users/{id}"')).toBe("https://a.co/users/{id}");
    expect(at("(see https://a.co/x).")).toBe("https://a.co/x");
    expect(at("https://a.co/x_(y)")).toBe("https://a.co/x_(y)");
    expect(at('"https://a.co/x\\n"')).toBe("https://a.co/x");
    expect(at('<a href="https://a.co/?a=1&amp;b=2">')).toBe("https://a.co/?a=1&b=2");
    expect(linkAt('"https://a.co", "x"', 17)).toBeNull();
  });
  it("sends credentials only to the server they were for", () => {
    const from = emptyReq({ method: "POST", url: "api.a.co/x", headers: [row("X-Key", "k"), row("Content-Type", "a/b"), row("Off", "1", false)], body: { type: "json", text: "{}", fields: [] }, auth: { ...emptyAuth(), type: "bearer", token: "t" } });
    expect(followLink(from, "https://api.a.co/y?p=2")).toEqual(emptyReq({ url: "https://api.a.co/y?p=2", params: [row("p", "2")], headers: [row("X-Key", "k")], auth: from.auth }));
    for (const u of ["https://a.co/y", "http://api.a.co/y", "https://api.a.co:8443/y", "https://api.a.co.evil.com/", "https://api.a.co@evil.com/"]) expect(followLink(from, u)).toMatchObject({ headers: [], auth: { type: "none", token: "" } });
  });
  it("doesn't repeat a key the link already has", () => {
    const from = emptyReq({ url: "https://a.co/x", auth: { ...emptyAuth(), type: "apikey", key: "k", value: "v", in: "query" } });
    expect(buildWire(followLink(from, "https://a.co/x?k=v&p=2")).url).toBe("https://a.co/x?k=v&p=2");
    expect(buildWire(followLink(from, "https://a.co/x?p=2")).url).toBe("https://a.co/x?p=2&k=v");
  });
});
