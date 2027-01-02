import type { Req } from "./types";
import { addQuery, fullUrl } from "./url";

export interface Wire {
  method: string;
  url: string;
  headers: [string, string][];
  body:
    | { kind: "none" }
    | { kind: "text"; text: string }
    | { kind: "multipart"; fields: { name: string; value: string; file: boolean }[] };
  /** Not a header, because the answer depends on what the server asks. */
  digest?: { username: string; password: string };
}

const base64 = (s: string) => {
  let bin = "";
  for (const b of new TextEncoder().encode(s)) bin += String.fromCharCode(b);
  return btoa(bin);
};

const CONTENT_TYPE = {
  json: "application/json",
  text: "text/plain",
  xml: "application/xml",
  form: "application/x-www-form-urlencoded",
} as const;

/** Resolve a request into exactly what goes on the wire. Used by Send and Copy as Code. */
export function buildWire(req: Req): Wire {
  let url = fullUrl(req.url);
  const headers = req.headers.filter((h) => h.on && h.name.trim()).map((h): [string, string] => [h.name.trim(), h.value]);
  const add = (name: string, value: string) => {
    // A header typed by hand wins over one we would add.
    if (!headers.some(([n]) => n.toLowerCase() === name.toLowerCase())) headers.push([name, value]);
  };

  const a = req.auth;
  if (a.type === "bearer" && a.token.trim()) add("Authorization", `Bearer ${a.token.trim()}`);
  if (a.type === "basic" && (a.username || a.password)) add("Authorization", `Basic ${base64(`${a.username}:${a.password}`)}`);
  if (a.type === "apikey" && a.key.trim()) {
    if (a.in === "query") url = addQuery(url, a.key.trim(), a.value);
    else add(a.key.trim(), a.value);
  }

  const typed = headers.some(([n]) => n.toLowerCase() === "authorization");
  const digest = a.type === "digest" && (a.username || a.password) && !typed ? { username: a.username, password: a.password } : undefined;

  const { type, text } = req.body;
  const fields = req.body.fields.filter((f) => f.on && f.name);
  let body: Wire["body"] = { kind: "none" };
  if (type === "multipart") {
    body = { kind: "multipart", fields: fields.map((f) => ({ name: f.name, value: f.value, file: !!f.file })) };
  } else if (type === "form") {
    body = { kind: "text", text: new URLSearchParams(fields.map((f) => [f.name, f.value])).toString() };
    add("Content-Type", CONTENT_TYPE.form);
  } else if (type !== "none" && text) {
    body = { kind: "text", text };
    add("Content-Type", CONTENT_TYPE[type]);
  }
  return { method: req.method, url, headers, body, ...(digest ? { digest } : {}) };
}
