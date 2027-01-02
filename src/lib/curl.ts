import type { Wire } from "./build";
import { emptyAuth, emptyReq, row, type Req } from "./types";
import { parseQuery, withUrl } from "./url";

const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

export function toCurl(w: Wire): string {
  const parts = [`curl ${quote(w.url)}`];
  const hasBody = w.body.kind !== "none";
  if (w.method === "HEAD") parts[0] = `curl --head ${quote(w.url)}`;
  else if (w.method !== (hasBody ? "POST" : "GET")) parts[0] = `curl -X ${w.method} ${quote(w.url)}`;
  if (w.digest) parts.push(`--digest -u ${quote(`${w.digest.username}:${w.digest.password}`)}`);
  for (const [k, v] of w.headers) {
    // curl writes the boundary itself, and needs `Name;` for an empty value.
    if (w.body.kind === "multipart" && k.toLowerCase() === "content-type") continue;
    parts.push(`-H ${quote(v ? `${k}: ${v}` : `${k};`)}`);
  }
  if (w.body.kind === "text") parts.push(`--data-raw ${quote(w.body.text)}`);
  if (w.body.kind === "multipart") {
    for (const f of w.body.fields) {
      parts.push(f.file ? `-F ${quote(`${f.name}=@${f.value}`)}` : `--form-string ${quote(`${f.name}=${f.value}`)}`);
    }
  }
  return parts.join(" \\\n  ");
}

/** Split like a POSIX shell, including $'…' which browsers emit. */
export function shellSplit(src: string): string[] {
  const out: string[] = [];
  let cur = "";
  let open = false;
  let i = 0;
  const esc: Record<string, string> = { n: "\n", t: "\t", r: "\r", "0": "\0", a: "\x07", b: "\b", f: "\f", v: "\v" };
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      const crlf = src[i + 1] === "\r" && src[i + 2] === "\n";
      if (src[i + 1] === "\n" || crlf) i += crlf ? 3 : 2;
      else {
        cur += src[i + 1] ?? "";
        open = true;
        i += 2;
      }
    } else if (c === "'") {
      const end = src.indexOf("'", i + 1);
      if (end < 0) throw new Error("A quote in that command is never closed");
      cur += src.slice(i + 1, end);
      open = true;
      i = end + 1;
    } else if (c === "$" && src[i + 1] === "'") {
      i += 2;
      open = true;
      while (i < src.length && src[i] !== "'") {
        if (src[i] !== "\\") cur += src[i++];
        else {
          const hex = /^\\(?:u([0-9a-fA-F]{4})|x([0-9a-fA-F]{1,2}))/.exec(src.slice(i, i + 6));
          if (hex) {
            cur += String.fromCharCode(parseInt(hex[1] ?? hex[2], 16));
            i += hex[0].length;
          } else {
            cur += esc[src[i + 1]] ?? src[i + 1] ?? "";
            i += 2;
          }
        }
      }
      i++;
    } else if (c === '"') {
      i++;
      open = true;
      while (i < src.length && src[i] !== '"') {
        if (src[i] === "\\" && src[i + 1] === "\n") i += 2;
        else if (src[i] === "\\" && '"\\$`'.includes(src[i + 1])) {
          cur += src[i + 1];
          i += 2;
        } else cur += src[i++];
      }
      if (i >= src.length) throw new Error("A quote in that command is never closed");
      i++;
    } else if (/\s/.test(c)) {
      if (open) out.push(cur);
      cur = "";
      open = false;
      i++;
    } else {
      cur += c;
      open = true;
      i++;
    }
  }
  if (open) out.push(cur);
  return out;
}

export const looksLikeCurl = (s: string) => /^\s*(\$\s+)?curl\s/.test(s);

/** Long options we skip but which take a value, so it isn't mistaken for the URL. */
const SKIP_VALUE = new Set([
  "--output", "--max-time", "--connect-timeout", "--proxy", "--cacert", "--cert", "--key", "--retry", "--write-out",
  "--resolve", "--limit-rate", "--cookie-jar", "--max-redirs", "--interface", "--ciphers", "--retry-delay", "--proxy-user",
]);
const SHORT: Record<string, string> = {
  X: "--request", H: "--header", d: "--data", F: "--form", u: "--user", b: "--cookie", A: "--user-agent",
  e: "--referer", G: "--get", I: "--head", o: "--output", m: "--max-time", x: "--proxy", w: "--write-out",
  c: "--cookie-jar", E: "--cert",
};
const TAKES = new Set([
  "--request", "--header", "--data", "--data-raw", "--data-binary", "--data-ascii", "--data-urlencode", "--json",
  "--form", "--form-string", "--user", "--cookie", "--user-agent", "--referer", "--url", "--oauth2-bearer", ...SKIP_VALUE,
]);

export function parseCurl(src: string): Req {
  const argv = shellSplit(src.trim().replace(/^\$\s+/, ""));
  if (argv.shift() !== "curl") throw new Error("That isn't a cURL command");

  const opts: [string, string][] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "|" || a === ";" || a === "&&" || a === ">") break;
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const name = eq > 0 && !TAKES.has(a) ? a.slice(0, eq) : a;
      if (TAKES.has(name)) opts.push([name, name === a ? (argv[++i] ?? "") : a.slice(eq + 1)]);
      else opts.push([name, ""]);
    } else if (a.startsWith("-") && a.length > 1) {
      // Bundled flags: -sSL, -XPOST, -sXPOST
      for (let j = 1; j < a.length; j++) {
        const name = SHORT[a[j]];
        if (name && TAKES.has(name)) {
          opts.push([name, a.slice(j + 1) || (argv[++i] ?? "")]);
          break;
        }
        if (name) opts.push([name, ""]);
      }
    } else opts.push(["--url", a]);
  }

  const req = emptyReq();
  const data: string[] = [];
  let method = "";
  let get = false;
  let json = false;
  const header = (n: string, v: string) => req.headers.push(row(n, v));
  for (const [o, v] of opts) {
    if (o === "--url") req.url ||= v;
    else if (o === "--request") method = v.toUpperCase();
    else if (o === "--header") {
      const m = /^([^:;]+)(?::\s*([\s\S]*)|;)$/.exec(v);
      if (m) header(m[1].trim(), m[2] ?? "");
    } else if (o === "--data-urlencode") {
      const m = /^([^=]*)=([\s\S]*)$/.exec(v);
      data.push(m ? (m[1] ? `${m[1]}=` : "") + encodeURIComponent(m[2]) : encodeURIComponent(v));
    } else if (o === "--json") {
      json = true;
      data.push(v);
    } else if (o.startsWith("--data")) data.push(v);
    else if (o === "--form" || o === "--form-string") {
      const i = v.indexOf("=");
      const value = v.slice(i + 1);
      const file = o === "--form" && value.startsWith("@");
      req.body.type = "multipart";
      req.body.fields.push({ ...row(v.slice(0, i), file ? value.slice(1).replace(/;(type|filename)=.*$/, "") : value), ...(file ? { file } : {}) });
    } else if (o === "--user") {
      const i = v.indexOf(":");
      req.auth = { ...emptyAuth(), type: "basic", username: i < 0 ? v : v.slice(0, i), password: i < 0 ? "" : v.slice(i + 1) };
    } else if (o === "--oauth2-bearer") req.auth = { ...emptyAuth(), type: "bearer", token: v };
    else if (o === "--cookie") header("Cookie", v);
    else if (o === "--user-agent") header("User-Agent", v);
    else if (o === "--referer") header("Referer", v);
    else if (o === "--get") get = true;
    else if (o === "--head") method ||= "HEAD";
  }
  if (req.auth.type === "basic" && opts.some(([o]) => o === "--digest")) req.auth.type = "digest";
  if (!req.url) throw new Error("That cURL command has no URL");

  let url = req.url;
  if (data.length && get) url += (url.includes("?") ? "&" : "?") + data.join("&");
  else if (data.length) {
    const text = data.join(json ? "" : "&");
    const i = req.headers.findIndex((h) => h.name.toLowerCase() === "content-type");
    const type = i < 0 ? "" : req.headers[i].value.toLowerCase();
    if (json || type.includes("json") || (!type && isJson(text))) req.body = { type: "json", text, fields: [] };
    else if (type.includes("xml")) req.body = { type: "xml", text, fields: [] };
    else if (!type || type.includes("urlencoded")) {
      req.body = { type: "form", text: "", fields: parseQuery(`?${text}`) };
      if (i >= 0) req.headers.splice(i, 1);
    } else req.body = { type: "text", text, fields: [] };
  }
  req.method = method || (req.body.type === "none" ? "GET" : "POST");
  return withUrl(req, url);
}

function isJson(s: string) {
  try {
    return typeof JSON.parse(s) === "object";
  } catch {
    return false;
  }
}
