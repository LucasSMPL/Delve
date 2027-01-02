import { emptyAuth, emptyReq, row, type Auth, type NewNode, type Req } from "../types";
import { withParams, withUrl } from "../url";
import { apikey, basic, bearer, digest, fillNodes, folder, list, missingNote, text, type Imported, type Vars } from "./util";

const FOLDER = "folder";
export const isBruno = (d: any) =>
  Array.isArray(d?.items) && !d.info && (Array.isArray(d.environments) || d.brunoConfig || list(d.items).some((i) => i.request?.url !== undefined || i.type === FOLDER));

function auth(a: any, inherited: Auth, skipped: Set<string>): Auth {
  const mode = a?.mode;
  if (!mode || mode === "inherit") return inherited;
  if (mode === "none") return emptyAuth();
  if (mode === "bearer") return bearer(text(a.bearer?.token));
  if (mode === "basic") return basic(text(a.basic?.username), text(a.basic?.password));
  if (mode === "digest") return digest(text(a.digest?.username), text(a.digest?.password));
  if (mode === "apikey") return apikey(text(a.apikey?.key), text(a.apikey?.value), a.apikey?.placement === "queryparams" ? "query" : "header");
  skipped.add(mode);
  return emptyAuth();
}

const rows = (l: any) => list(l).map((x) => row(text(x.name), text(x.value), x.enabled !== false));

function request(r: any, inherited: Auth, skipped: Set<string>): Req {
  let url = text(r.url);
  const params = list(r.params);
  for (const p of params.filter((p) => p.type === "path" && p.value)) url = url.replace(`/:${p.name}`, () => `/${p.value}`);
  let req = withUrl(emptyReq({ method: text(r.method).toUpperCase() || "GET", auth: auth(r.auth, inherited, skipped), notes: text(r.docs) }), url);
  const query = params.filter((p) => p.type !== "path");
  if (query.some((p) => p.enabled === false)) req = withParams(req, rows(query));
  req.headers = rows(r.headers);
  const b = r.body ?? {};
  if (b.mode === "json" || b.mode === "text" || b.mode === "xml") req.body = { type: b.mode, text: text(b[b.mode]), fields: [] };
  else if (b.mode === "formUrlEncoded") req.body = { type: "form", text: "", fields: rows(b.formUrlEncoded) };
  else if (b.mode === "multipartForm") {
    req.body = {
      type: "multipart", text: "",
      fields: list(b.multipartForm).map((f) => ({
        ...row(text(f.name), text(f.type === "file" ? list(f.value)[0] : f.value), f.enabled !== false), ...(f.type === "file" ? { file: true } : {}),
      })),
    };
  } else if (b.mode === "graphql") {
    let variables: unknown = {};
    try {
      variables = JSON.parse(b.graphql?.variables || "{}");
    } catch { /* keep the query */ }
    req.body = { type: "json", text: JSON.stringify({ query: text(b.graphql?.query), variables }, null, 2), fields: [] };
  }
  return req;
}

export function importBruno(d: any): Imported {
  const skipped = new Set<string>();
  let scripts = false;
  const walk = (items: any[], inherited: Auth): NewNode[] =>
    items.flatMap((it): NewNode[] => {
      if (it.type === FOLDER) return [folder(text(it.name), walk(list(it.items), auth(it.root?.request?.auth, inherited, skipped)))];
      if (!it.request) return [];
      if (it.request.script?.req || it.request.script?.res || it.request.tests) scripts = true;
      return [{ kind: "request", name: text(it.name) || text(it.request.url), request: request(it.request, inherited, skipped) }];
    });
  const tree = [folder(text(d.name), walk(d.items, auth(d.root?.request?.auth, emptyAuth(), skipped)))];
  const vars: Vars = new Map();
  for (const v of list(d.root?.request?.vars?.req)) if (v.enabled !== false) vars.set(v.name, text(v.value));
  const envs = list(d.environments);
  for (const v of list(envs[0]?.variables)) if (v.enabled !== false && !v.secret) vars.set(v.name, text(v.value));
  const { nodes, missing } = fillNodes(tree, vars);
  const notes = missingNote(missing);
  if (envs.length > 1) notes.push(`There were ${envs.length} environments. Values came from "${envs[0].name}".`);
  if (skipped.size) notes.push(`Not supported, so left out: ${[...skipped].join(", ")} auth.`);
  if (scripts) notes.push("Scripts and tests were left out.");
  return { source: "Bruno Collection", nodes, notes };
}
