import { emptyAuth, emptyReq, row, type Auth, type NewNode, type Req } from "../types";
import { withParams, withUrl } from "../url";
import { apikey, basic, bearer, digest, fillNodes, folder, list, missingNote, text, textType, type Imported, type Vars } from "./util";

export const isPostman = (d: any) => Array.isArray(d?.item) && !!d.info;
export const isPostmanEnv = (d: any) => Array.isArray(d?.values) && !d.item;

export function postmanVars(d: any, into: Vars = new Map()): Vars {
  for (const v of list(d?.values ?? d?.variable)) {
    const key = v.key ?? v.id;
    if (key && v.enabled !== false && !v.disabled) into.set(key, text(v.value));
  }
  return into;
}

/** null means "inherit from the parent". */
function auth(a: any, skipped: Set<string>): Auth | null {
  if (!a?.type) return null;
  // v2.1 stores [{key, value}], v2.0 stores an object.
  const raw = a[a.type];
  const o = Array.isArray(raw) ? Object.fromEntries(raw.map((x: any) => [x.key, x.value])) : (raw ?? {});
  if (a.type === "noauth") return emptyAuth();
  if (a.type === "bearer") return bearer(text(o.token));
  if (a.type === "basic") return basic(text(o.username), text(o.password));
  if (a.type === "digest") return digest(text(o.username), text(o.password));
  if (a.type === "apikey") return apikey(text(o.key), text(o.value), text(o.in));
  skipped.add(a.type);
  return emptyAuth();
}

function request(r: any, inherited: Auth, skipped: Set<string>): Req {
  if (typeof r === "string") return withUrl(emptyReq(), r);
  const req = emptyReq({ method: text(r.method).toUpperCase() || "GET", auth: auth(r.auth, skipped) ?? inherited, notes: text(r.description?.content ?? r.description) });

  let url = typeof r.url === "string" ? r.url : text(r.url?.raw);
  if (!url && r.url?.host) {
    url = `${r.url.protocol ? `${r.url.protocol}://` : ""}${list(r.url.host).join(".") || r.url.host}/${list(r.url.path).join("/")}`;
  }
  for (const v of list(r.url?.variable)) {
    if (v.key && v.value) url = url.replace(new RegExp(`/:${v.key.replace(/\W/g, "\\$&")}(?=[/?#]|$)`), () => `/${v.value}`);
  }
  req.url = url;
  const query = list(r.url?.query);
  // Postman keeps disabled params out of `raw`, so prefer its table when there is one.
  const out = query.some((q) => q.disabled)
    ? withParams(req, query.map((q) => row(text(q.key), text(q.value), !q.disabled)))
    : withUrl(req, url);

  const headers = typeof r.header === "string"
    ? r.header.split("\n").filter(Boolean).map((l: string) => ({ key: l.split(":")[0], value: l.split(":").slice(1).join(":").trim() }))
    : list(r.header);
  out.headers = headers.map((h: any) => row(text(h.key), text(h.value), !h.disabled));

  const b = r.body;
  const fields = (l: any) => list(l).map((f) => row(text(f.key), text(f.value), !f.disabled));
  if (b && !b.disabled) {
    if (b.mode === "raw" && b.raw) {
      const mime = out.headers.find((h) => h.name.toLowerCase() === "content-type")?.value ?? "";
      out.body = { type: textType(b.options?.raw?.language ?? mime), text: b.raw, fields: [] };
    } else if (b.mode === "urlencoded") out.body = { type: "form", text: "", fields: fields(b.urlencoded) };
    else if (b.mode === "formdata") {
      out.body = {
        type: "multipart",
        text: "",
        fields: list(b.formdata).map((f) =>
          f.type === "file" ? { ...row(text(f.key), text(Array.isArray(f.src) ? f.src[0] : f.src), !f.disabled), file: true } : row(text(f.key), text(f.value), !f.disabled),
        ),
      };
    } else if (b.mode === "graphql") {
      let variables: unknown = {};
      try {
        variables = JSON.parse(b.graphql?.variables || "{}");
      } catch { /* keep the query */ }
      out.body = { type: "json", text: JSON.stringify({ query: text(b.graphql?.query), variables }, null, 2), fields: [] };
    } else if (b.mode) skipped.add(`${b.mode} body`);
  }
  return out;
}

export function importPostman(d: any, env: Vars): Imported {
  const skipped = new Set<string>();
  let scripts = false;
  const walk = (items: any[], inherited: Auth): NewNode[] =>
    items.map((it) => {
      if (list(it.event).some((e) => list(e.script?.exec).join("").trim())) scripts = true;
      if (Array.isArray(it.item)) return folder(text(it.name), walk(it.item, auth(it.auth, skipped) ?? inherited));
      return { kind: "request", name: text(it.name) || "Untitled", request: request(it.request ?? "", inherited, skipped) };
    });
  const tree = [folder(text(d.info.name), walk(d.item, auth(d.auth, skipped) ?? emptyAuth()))];
  if (list(d.event).some((e) => list(e.script?.exec).join("").trim())) scripts = true;
  // As in Postman, an environment's value wins over the collection's.
  const { nodes, missing } = fillNodes(tree, new Map([...postmanVars(d), ...env]));
  const notes = missingNote(missing);
  if (notes.length) notes.push("If you use a Postman environment, choose its file together with this one.");
  if (skipped.size) notes.push(`Not supported, so left out: ${[...skipped].join(", ")}.`);
  if (scripts) notes.push("Scripts and tests were left out.");
  return { source: "Postman Collection", nodes, notes };
}
