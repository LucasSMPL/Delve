import type { Wire } from "./build";
import { toCurl } from "./curl";
import { formatJson } from "./format";

export type Lang = "curl" | "javascript" | "python" | "go" | "rust";

/** `short` is for buttons and messages, `label` for the menu. */
export const LANGS: { id: Lang; label: string; short: string }[] = [
  { id: "curl", label: "cURL", short: "cURL" },
  { id: "javascript", label: "JavaScript / TypeScript", short: "JavaScript" },
  { id: "python", label: "Python", short: "Python" },
  { id: "go", label: "Go", short: "Go" },
  { id: "rust", label: "Rust", short: "Rust" },
];
/** Settings can hold a language this version doesn't know. */
export const langOf = (id: string) => LANGS.find((l) => l.id === id) ?? LANGS[0];

/** A JSON string is also a valid JavaScript and Python string. */
const str = (s: string) => JSON.stringify(s);
const ascii = (s: string) => /^[\x00-\x7f]*$/.test(s);
const fileName = (path: string) => path.split("/").pop() || "file";
const indent = (s: string, by: string) => s.replace(/\n/g, `\n${by}`);

/** The body as an object or array, but only if writing it as code changes no value (big numbers, repeated keys). */
function literal(text: string): unknown {
  try {
    const v = JSON.parse(text);
    if (v && typeof v === "object" && !text.includes("__proto__") && formatJson(text) === JSON.stringify(v, null, 2)) return v;
  } catch {
    // Not JSON.
  }
}

/** fetch and requests take one value per name. */
function merged(headers: Wire["headers"]): Wire["headers"] {
  const out: Wire["headers"] = [];
  for (const [k, v] of headers) {
    const has = out.find(([n]) => n.toLowerCase() === k.toLowerCase());
    if (has) has[1] += (k.toLowerCase() === "cookie" ? "; " : ", ") + v;
    else out.push([k, v]);
  }
  return out;
}

function javascript(w: Wire): string {
  const b = w.body;
  const bodyless = w.method === "GET" || w.method === "HEAD";
  const before: string[] = [];
  const options: string[] = [];
  if (w.method !== "GET") options.push(`method: ${str(w.method)}`);
  // fetch wants one byte per character.
  const value = (v: string) => str(ascii(v) ? v : String.fromCharCode(...new TextEncoder().encode(v)));
  if (w.headers.length) options.push(`headers: {\n${merged(w.headers).map(([k, v]) => `    ${str(k)}: ${value(v)},\n`).join("")}  }`);
  // It doesn't read the algorithm from the challenge.
  if (w.digest) before.push("// npm install digest-fetch", '// If the server wants SHA-256, add { algorithm: "SHA-256" } after the password.', `import DigestClient from "digest-fetch";\n`);
  if (b.kind !== "none" && bodyless) before.push(`// fetch can't send a body with ${w.method}, so it's left out.`);
  else if (b.kind === "text") {
    const v = literal(b.text);
    options.push(`body: ${v ? `JSON.stringify(${indent(JSON.stringify(v, null, 2), "  ")})` : str(b.text)}`);
  } else if (b.kind === "multipart") {
    if (b.fields.some((f) => f.file)) before.push(`import { openAsBlob } from "node:fs";\n`);
    before.push("const form = new FormData();");
    for (const f of b.fields) before.push(`form.append(${str(f.name)}, ${f.file ? `await openAsBlob(${str(f.value)}), ${str(fileName(f.value))}` : str(f.value)});`);
    before.push("");
    options.push("body: form");
  }
  if (w.digest) before.push(`const client = new DigestClient(${str(w.digest.username)}, ${str(w.digest.password)});`);
  const args = options.length ? `, {\n${options.map((o) => `  ${o},\n`).join("")}}` : "";
  return `${before.map((l) => `${l}\n`).join("")}const response = await ${w.digest ? "client." : ""}fetch(${str(w.url)}${args});\nconsole.log(response.status, await response.text());\n`;
}

function pyLiteral(v: unknown, pad = ""): string {
  if (v === null) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v !== "object") return JSON.stringify(v);
  const inner = `${pad}    `;
  const list = Array.isArray(v);
  const items = list ? v.map((x) => pyLiteral(x, inner)) : Object.entries(v).map(([k, x]) => `${str(k)}: ${pyLiteral(x, inner)}`);
  const [open, shut] = list ? "[]" : "{}";
  return items.length ? `${open}\n${items.map((i) => `${inner}${i},\n`).join("")}${pad}${shut}` : open + shut;
}

function python(w: Wire): string {
  const b = w.body;
  const pyStr = (s: string) => str(s) + (ascii(s) ? "" : ".encode()");
  const json = b.kind === "text" ? literal(b.text) : undefined;
  // `json=` sets this one itself.
  const headers = merged(w.headers).filter(([k, v]) => !(json && k.toLowerCase() === "content-type" && v === "application/json"));
  const known = /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(w.method);
  const args = [str(w.url)];
  if (!known) args.unshift(str(w.method));
  if (headers.length) args.push(`headers={\n${headers.map(([k, v]) => `        ${str(k)}: ${pyStr(v)},\n`).join("")}    }`);
  if (json) args.push(`json=${pyLiteral(json, "    ")}`);
  else if (b.kind === "text") args.push(`data=${pyStr(b.text)}`);
  if (b.kind === "multipart") {
    const field = (f: (typeof b.fields)[number]) => (f.file ? `(${str(fileName(f.value))}, open(${str(f.value)}, "rb"))` : `(None, ${str(f.value)})`);
    args.push(`files=[\n${b.fields.map((f) => `        (${str(f.name)}, ${field(f)}),\n`).join("")}    ]`);
  }
  if (w.digest) args.push(`auth=HTTPDigestAuth(${str(w.digest.username)}, ${str(w.digest.password)})`);
  const call = args.length === 1 ? args[0] : `\n${args.map((a) => `    ${a},\n`).join("")}`;
  return `import requests\n${w.digest ? "from requests.auth import HTTPDigestAuth\n" : ""}\nresponse = requests.${known ? w.method.toLowerCase() : "request"}(${call})\nprint(response.status_code, response.text)\n`;
}

// A byte order mark isn't allowed inside Go source.
const goQuoted = (s: string) => str(s).replace(/\ufeff/g, "\\ufeff");
const goStr = (s: string) => (/["\n]/.test(s) && !/[`\r\0\ufeff]/.test(s) ? `\`${s}\`` : goQuoted(s));

function go(w: Wire): string {
  const b = w.body;
  const files = b.kind === "multipart" && b.fields.some((f) => f.file);
  const imports = ["fmt", "io", "net/http"];
  const lines: string[] = [];
  const check = "if err != nil {\n\t\tpanic(err)\n\t}";
  if (b.kind === "text") {
    imports.push("strings");
    lines.push(`body := strings.NewReader(${goStr(b.text)})`);
  }
  if (b.kind === "multipart") {
    imports.push("bytes", "mime/multipart");
    if (files) imports.push("os", "path/filepath");
    lines.push("body := &bytes.Buffer{}", "form := multipart.NewWriter(body)");
    for (const f of b.fields) lines.push(f.file ? `addFile(form, ${goQuoted(f.name)}, ${goQuoted(f.value)})` : `form.WriteField(${goQuoted(f.name)}, ${goStr(f.value)})`);
    lines.push("form.Close()", "");
  }
  lines.push(`req, err := http.NewRequest(${str(w.method)}, ${goQuoted(w.url)}, ${b.kind === "none" ? "nil" : "body"})`, check);
  const seen = new Set<string>();
  for (const [k, v] of w.headers) {
    const name = k.toLowerCase();
    // Go only looks at the Host field.
    lines.push(name === "host" ? `req.Host = ${goQuoted(v)}` : `req.Header.${seen.has(name) ? "Add" : "Set"}(${str(k)}, ${goQuoted(v)})`);
    seen.add(name);
  }
  if (b.kind === "multipart") lines.push(`req.Header.Set("Content-Type", form.FormDataContentType())`);
  lines.push("", ...(w.digest ? [`client := &http.Client{Transport: &digest.Transport{Username: ${goQuoted(w.digest.username)}, Password: ${goQuoted(w.digest.password)}}}`] : []), `res, err := ${w.digest ? "client" : "http.DefaultClient"}.Do(req)`, check, "defer res.Body.Close()", "", "data, err := io.ReadAll(res.Body)", check, "fmt.Println(res.StatusCode, string(data))");
  const helper = `
func addFile(form *multipart.Writer, name, path string) {
	data, err := os.ReadFile(path)
	if err != nil {
		panic(err)
	}
	part, err := form.CreateFormFile(name, filepath.Base(path))
	if err != nil {
		panic(err)
	}
	part.Write(data)
}
`;
  return `${w.digest ? "// go get github.com/icholy/digest\n" : ""}package main\n\nimport (\n${imports.sort().map((i) => `\t"${i}"\n`).join("")}${w.digest ? `\n\t"github.com/icholy/digest"\n` : ""})\n\nfunc main() {\n${lines.map((l) => (l ? `\t${l}\n` : "\n")).join("")}}\n${files ? helper : ""}`;
}

const rustQuoted = (s: string) => str(s).replace(/\\(u[0-9a-f]{4}|.)/g, (all, e: string) => (e[0] === "u" ? `\\u{${e.slice(1)}}` : e === "b" ? "\\u{8}" : e === "f" ? "\\u{c}" : all));
function rustStr(s: string) {
  if (!/["\n]/.test(s) || /[\r\0]/.test(s)) return rustQuoted(s);
  let hashes = "#";
  while (s.includes(`"${hashes}`)) hashes += "#";
  return `r${hashes}"${s}"${hashes}`;
}

function rust(w: Wire): string {
  const b = w.body;
  const known = /^(GET|POST|PUT|PATCH|DELETE|HEAD)$/.test(w.method);
  const calls = [known ? `.${w.method.toLowerCase()}(${rustQuoted(w.url)})` : `.request(${str(w.method)}.parse()?, ${rustQuoted(w.url)})`];
  for (const [k, v] of w.headers) calls.push(`.header(${str(k)}, ${rustQuoted(v)}${ascii(v) ? "" : ".as_bytes()"})`);
  if (b.kind === "text") calls.push(`.body(${rustStr(b.text)})`);
  if (b.kind === "multipart") calls.push(".multipart(form)");
  const form = b.kind !== "multipart" ? "" : `    let form = Form::new()${b.fields.map((f) => `\n        ${f.file ? `.file(${rustQuoted(f.name)}, ${rustQuoted(f.value)})?` : `.text(${rustQuoted(f.name)}, ${rustStr(f.value)})`}`).join("")};\n`;
  const add = `// cargo add reqwest --features blocking${form ? ",multipart" : ""}`;
  const chain = calls.map((c) => `\n        ${c}`).join("");
  const print = `    println!("{} {}", response.status(), response.text()?);\n    Ok(())\n}\n`;
  if (w.digest) return rustDigest(w, w.digest, add, form, chain, print);
  return `${add}
use reqwest::blocking::${form ? "{multipart::Form, Client}" : "Client"};

fn main() -> Result<(), Box<dyn std::error::Error>> {
${form}    let response = Client::new()${chain}
        .send()?;
${print}`;
}

/** Spelled out, because the crate that does it in one call can't resend a form. */
function rustDigest(w: Wire, login: NonNullable<Wire["digest"]>, add: string, form: string, chain: string, print: string): string {
  const { pathname = "/", search = "" } = URL.canParse(w.url) ? new URL(w.url) : {};
  return `${add}
// cargo add digest_auth
use digest_auth::{AuthContext, Qop};
use reqwest::blocking::{${form ? "multipart::Form, " : ""}Client, RequestBuilder};
use std::error::Error;

fn request() -> Result<RequestBuilder, Box<dyn Error>> {
${form}    Ok(Client::new()${chain})
}

fn main() -> Result<(), Box<dyn Error>> {
    let mut response = request()?.send()?;
    // The server asks for a login, so send the request again with the answer.
    let asked = response.headers().get_all("www-authenticate").iter().find(|h| h.as_bytes().starts_with(b"Digest"));
    if let Some(challenge) = asked {
        let mut challenge = digest_auth::parse(challenge.to_str()?)?;
        challenge.qop = challenge.qop.map(|_| vec![Qop::AUTH]);
        let login = AuthContext::new_with_method(${rustQuoted(login.username)}, ${rustQuoted(login.password)}, ${rustQuoted(pathname + search)}, None::<&[u8]>, ${str(w.method)}.into());
        let answer = challenge.respond(&login)?.to_header_string();
        response = request()?.header("Authorization", answer).send()?;
    }
${print}`;
}

/** A program that sends the request as it is, credentials included. */
export function toCode(lang: Lang, w: Wire): string {
  if (lang === "curl") return toCurl(w);
  // Sending trims header values too, and multipart encoders write their own content type.
  const headers = w.headers.map(([k, v]): [string, string] => [k, v.trim()]).filter(([k]) => w.body.kind !== "multipart" || k.toLowerCase() !== "content-type");
  return { javascript, python, go, rust }[lang]({ ...w, headers });
}
