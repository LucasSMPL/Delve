import { emptyAuth, type Auth, type NewNode, type Req, type Row } from "../types";
import { withParams } from "../url";

export interface Imported {
  /** e.g. "Postman Collection" */
  source: string;
  nodes: NewNode[];
  /** Things the user should know didn't come across. */
  notes: string[];
}

export type Vars = Map<string, string>;

export const text = (v: unknown): string => (v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v));
export const list = (v: unknown): any[] => (Array.isArray(v) ? v : []);
export const folder = (name: string, children: NewNode[]): NewNode => ({ kind: "folder", name: name || "Untitled", children });

/** `{ a: { b: 1 } }` → a.b = 1 */
export function flatten(o: any, into: Vars = new Map(), prefix = ""): Vars {
  for (const [k, v] of Object.entries(o ?? {})) {
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, into, `${prefix}${k}.`);
    else into.set(prefix + k, text(v));
  }
  return into;
}

/**
 * Delve has no environments, so {{variables}} become their values on import.
 * Unknown ones are left in place and reported.
 */
export function fillNodes(nodes: NewNode[], vars: Vars): { nodes: NewNode[]; missing: string[] } {
  const missing = new Set<string>();
  const fill = (s: string) => {
    for (let pass = 0; pass < 6 && s.includes("{{"); pass++) {
      const next = s.replace(/\{\{\s*(?:_\.)?([^{}]+?)\s*\}\}/g, (all, name) => vars.get(name) ?? all);
      if (next === s) break;
      s = next;
    }
    for (const m of s.matchAll(/\{\{\s*(?:_\.)?([^{}]+?)\s*\}\}/g)) missing.add(m[1]);
    return s;
  };
  const rows = (r: Row[]) => r.map((x) => ({ ...x, name: fill(x.name), value: fill(x.value) }));
  const auth = (a: Auth): Auth => ({
    ...a, token: fill(a.token), username: fill(a.username), password: fill(a.password), key: fill(a.key), value: fill(a.value),
  });
  const req = (r: Req): Req => {
    const out: Req = {
      method: r.method,
      url: r.url,
      params: rows(r.params),
      headers: rows(r.headers),
      body: { type: r.body.type, text: fill(r.body.text), fields: rows(r.body.fields) },
      auth: auth(r.auth),
      notes: r.notes,
    };
    // Names inside a query are already URL-encoded, so fill the table and rebuild from it.
    if (r.params.some((p) => `${p.name}${p.value}`.includes("{{"))) return withParams({ ...out, url: fill(r.url.split("?")[0]) }, out.params);
    return { ...out, url: fill(r.url) };
  };
  const walk = (n: NewNode): NewNode =>
    n.kind === "folder" ? { ...n, children: n.children.map(walk) } : { ...n, request: req(n.request) };
  return { nodes: nodes.map(walk), missing: [...missing] };
}

export function missingNote(missing: string[]): string[] {
  if (!missing.length) return [];
  const names = missing.slice(0, 4).map((m) => `{{${m}}}`).join(", ");
  const more = missing.length > 4 ? ` and ${missing.length - 4} more` : "";
  return [`No value was exported for ${names}${more}, so you'll need to fill ${missing.length > 1 ? "those" : "that"} in.`];
}

export const bearer = (token: string): Auth => ({ ...emptyAuth(), type: "bearer", token });
export const basic = (username: string, password: string): Auth => ({ ...emptyAuth(), type: "basic", username, password });
export const digest = (username: string, password: string): Auth => ({ ...basic(username, password), type: "digest" });
export const apikey = (key: string, value: string, where: string): Auth => ({
  ...emptyAuth(), type: "apikey", key, value, in: where === "query" ? "query" : "header",
});

/** Pick our body type from a content type. */
export function textType(mime: string): "json" | "xml" | "text" {
  return /json/i.test(mime) ? "json" : /xml/i.test(mime) ? "xml" : "text";
}

export function count(nodes: NewNode[]): { requests: number; folders: number } {
  let requests = 0;
  let folders = 0;
  for (const n of nodes) {
    if (n.kind === "request") requests++;
    else {
      const c = count(n.children);
      requests += c.requests;
      folders += c.folders + 1;
    }
  }
  return { requests, folders };
}
