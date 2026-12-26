import type { Req, Row } from "./types";

function split(url: string) {
  const h = url.indexOf("#");
  const hash = h < 0 ? "" : url.slice(h);
  const rest = h < 0 ? url : url.slice(0, h);
  const q = rest.indexOf("?");
  return { base: q < 0 ? rest : rest.slice(0, q), query: q < 0 ? null : rest.slice(q + 1), hash };
}

function decode(s: string) {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
}

/** Only what would change the meaning of the query; the rest stays readable. */
const encode = (s: string) => s.replace(/[&#%+\s]/g, (c) => encodeURIComponent(c));
const encodeName = (s: string) => encode(s).replace(/=/g, "%3D");

export function parseQuery(url: string): Row[] {
  const { query } = split(url);
  if (!query) return [];
  return query.split("&").filter(Boolean).map((p) => {
    const i = p.indexOf("=");
    return { name: decode(i < 0 ? p : p.slice(0, i)), value: i < 0 ? "" : decode(p.slice(i + 1)), on: true };
  });
}

/** The URL was edited: it owns the enabled params; disabled rows keep their place. */
export function withUrl(req: Req, url: string): Req {
  const params = parseQuery(url);
  req.params.forEach((r, i) => {
    if (!r.on) params.splice(Math.min(i, params.length), 0, r);
  });
  return { ...req, url, params };
}

/** The table was edited: rebuild the query from the enabled rows. */
export function withParams(req: Req, params: Row[]): Req {
  const { base, hash } = split(req.url);
  const q = params.filter((r) => r.on && (r.name || r.value)).map((r) => `${encodeName(r.name)}=${encode(r.value)}`);
  return { ...req, params, url: base + (q.length ? `?${q.join("&")}` : "") + hash };
}

export function addQuery(url: string, name: string, value: string) {
  const { base, query, hash } = split(url);
  return `${base}?${query ? `${query}&` : ""}${encodeURIComponent(name)}=${encodeURIComponent(value)}${hash}`;
}

/** Add a scheme the way a browser would: plain http for local addresses. */
export function fullUrl(url: string) {
  const u = url.trim();
  if (!u || /^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return u;
  const local = /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[|[\w-]+\.local\b)/i.test(u);
  return `${local ? "http" : "https"}://${u.replace(/^\/\//, "")}`;
}

/** Name for a request nobody has named yet. */
export function titleFor(req: Req) {
  const { base } = split(req.url);
  const path = base.replace(/^[a-z]+:\/\//i, "").replace(/\/+$/, "");
  return path || "New Request";
}
