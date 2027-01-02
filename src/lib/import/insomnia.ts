import { emptyAuth, emptyReq, row, type Auth, type NewNode, type Req } from "../types";
import { withParams, withUrl } from "../url";
import { apikey, basic, bearer, digest, fillNodes, flatten, folder, list, missingNote, text, textType, type Imported } from "./util";

export const isInsomnia4 = (d: any) => d?._type === "export" && Array.isArray(d.resources);
export const isInsomnia5 = (d: any) => typeof d?.type === "string" && d.type.startsWith("collection.insomnia.rest/5");

function auth(a: any, skipped: Set<string>): Auth | null {
  if (!a?.type) return null;
  if (a.type === "none" || a.disabled) return emptyAuth();
  if (a.type === "bearer") return bearer(text(a.token));
  if (a.type === "basic") return basic(text(a.username), text(a.password));
  if (a.type === "digest") return digest(text(a.username), text(a.password));
  if (a.type === "apikey") return apikey(text(a.key), text(a.value), a.addTo === "queryParams" ? "query" : "header");
  skipped.add(a.type);
  return emptyAuth();
}

function request(r: any, inherited: Auth, skipped: Set<string>): Req {
  let req = withUrl(emptyReq({ method: text(r.method).toUpperCase() || "GET", auth: auth(r.authentication, skipped) ?? inherited, notes: text(r.description ?? r.meta?.description) }), text(r.url));
  const params = list(r.parameters).filter((p) => p.name || p.value).map((p) => row(text(p.name), text(p.value), !p.disabled));
  if (params.length) req = withParams(req, [...req.params, ...params]);
  req.headers = list(r.headers).filter((h) => h.name).map((h) => row(text(h.name), text(h.value), !h.disabled));
  const b = r.body ?? {};
  const mime = text(b.mimeType);
  const fields = list(b.params).map((f) => ({
    ...row(text(f.name), text(f.type === "file" ? f.fileName : f.value), !f.disabled), ...(f.type === "file" ? { file: true } : {}),
  }));
  if (/urlencoded/.test(mime)) req.body = { type: "form", text: "", fields };
  else if (/multipart/.test(mime)) req.body = { type: "multipart", text: "", fields };
  else if (b.text) req.body = { type: /graphql/.test(mime) ? "json" : textType(mime), text: text(b.text), fields: [] };
  return req;
}

function finish(tree: NewNode[], env: any, subs: { name: string; data: any }[], skipped: Set<string>, other: number): Imported {
  const vars = flatten(env);
  // Sub-environments override the base; one set of values has to win.
  if (subs[0]) flatten(subs[0].data, vars);
  const { nodes, missing } = fillNodes(tree, vars);
  const notes = missingNote(missing);
  if (subs.length > 1) notes.push(`There were ${subs.length} environments. Values came from "${subs[0].name}".`);
  if (skipped.size) notes.push(`Not supported, so left out: ${[...skipped].join(", ")} auth.`);
  if (other) notes.push(`${other} gRPC or WebSocket request${other > 1 ? "s were" : " was"} left out.`);
  return { source: "Insomnia Export", nodes, notes };
}

export function importInsomnia4(d: any): Imported {
  const skipped = new Set<string>();
  const of = (type: string, parent?: string) =>
    d.resources
      .filter((r: any) => r._type === type && (parent === undefined || r.parentId === parent))
      .sort((a: any, b: any) => (a.metaSortKey ?? 0) - (b.metaSortKey ?? 0));
  const walk = (parent: string, inherited: Auth): NewNode[] => [
    ...of("request_group", parent).map((g: any) => folder(text(g.name), walk(g._id, auth(g.authentication, skipped) ?? inherited))),
    ...of("request", parent).map((r: any): NewNode => ({ kind: "request", name: text(r.name) || text(r.url), request: request(r, inherited, skipped) })),
  ];
  const other = of("grpc_request").length + of("websocket_request").length;
  const parts = of("workspace").map((w: any) => {
    const base = of("environment", w._id)[0];
    const subs = base ? of("environment", base._id) : [];
    return finish([folder(text(w.name), walk(w._id, emptyAuth()))], base?.data, subs, skipped, 0);
  });
  return {
    source: "Insomnia Export",
    nodes: parts.flatMap((p: Imported) => p.nodes),
    notes: [...new Set<string>([...parts.flatMap((p: Imported) => p.notes), ...(other ? [`${other} gRPC or WebSocket requests were left out.`] : [])])],
  };
}

export function importInsomnia5(d: any): Imported {
  const skipped = new Set<string>();
  let other = 0;
  const walk = (items: any[], inherited: Auth): NewNode[] =>
    items.flatMap((it): NewNode[] => {
      if (Array.isArray(it.children)) return [folder(text(it.name), walk(it.children, auth(it.authentication, skipped) ?? inherited))];
      if (!it.method) {
        other++;
        return [];
      }
      return [{ kind: "request", name: text(it.name) || text(it.url), request: request(it, inherited, skipped) }];
    });
  const tree = [folder(text(d.name), walk(list(d.collection), emptyAuth()))];
  return finish(tree, d.environments?.data, list(d.environments?.subEnvironments), skipped, other);
}
