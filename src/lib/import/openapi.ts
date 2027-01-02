import { emptyAuth, emptyReq, row, type Auth, type NewNode, type Req } from "../types";
import { withParams } from "../url";
import { apikey, basic, bearer, digest, folder, list, text, textType, type Imported } from "./util";

export const isOpenApi = (d: any) => !!d?.paths && (typeof d.openapi === "string" || String(d.swagger).startsWith("2"));

const VERBS = ["get", "post", "put", "patch", "delete", "head", "options"];

/** `from` is the link the spec was downloaded from. A spec may give its server relative to that. */
export function importOpenApi(d: any, from?: string): Imported {
  const v2 = !d.openapi;
  const notes: string[] = [];

  const deref = (o: any, hops = 0): any => {
    if (typeof o?.$ref !== "string" || hops > 20) return o ?? {};
    if (!o.$ref.startsWith("#/")) return {};
    const target = o.$ref.slice(2).split("/").reduce(
      (n: any, k: string) => n?.[decodeURIComponent(k).replace(/~1/g, "/").replace(/~0/g, "~")], d);
    return deref(target, hops + 1);
  };

  /** Example value for a schema. `path` stops recursive types. */
  const sample = (raw: any, path: any[] = []): any => {
    const s = deref(raw);
    if (s.example !== undefined) return s.example;
    if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
    if (s.default !== undefined) return s.default;
    if (s.const !== undefined) return s.const;
    if (list(s.enum).length) return s.enum[0];
    if (path.includes(s) || path.length > 8) return null;
    const next = [...path, s];
    if (s.allOf) {
      const parts = s.allOf.map((x: any) => sample(x, next));
      const own = s.properties ? sample({ ...s, allOf: undefined }, next) : {};
      return parts.every((p: any) => p && typeof p === "object") ? Object.assign({}, ...parts, own) : parts[0];
    }
    if (s.oneOf ?? s.anyOf) return sample((s.oneOf ?? s.anyOf)[0], next);
    const type = Array.isArray(s.type) ? s.type.find((t: string) => t !== "null") : s.type;
    if (type === "object" || s.properties) {
      const out: Record<string, any> = {};
      for (const [k, v] of Object.entries<any>(s.properties ?? {})) if (!deref(v).readOnly) out[k] = sample(v, next);
      return out;
    }
    if (type === "array") {
      const item = sample(s.items, next);
      return item === null ? [] : [item];
    }
    if (type === "integer" || type === "number") return s.minimum ?? 0;
    if (type === "boolean") return false;
    if (s.format === "date-time") return "2026-01-01T00:00:00Z";
    if (s.format === "date") return "2026-01-01";
    if (s.format === "uuid") return "00000000-0000-0000-0000-000000000000";
    if (s.format === "email") return "user@example.com";
    return type === "string" ? "" : null;
  };

  const firstExample = (m: any) => {
    if (m?.example !== undefined) return m.example;
    const e = deref(Object.values<any>(m?.examples ?? {})[0]);
    return e?.value;
  };

  const absolute = (url: string) => (from && /^(\/(?!\/)|$)/.test(url) ? new URL(from).origin + url : url);
  const serverUrl = (servers: any): string => {
    const s = list(servers)[0];
    return text(s?.url).replace(/\{([^}]+)\}/g, (all, k) => s.variables?.[k]?.default ?? all).replace(/\/$/, "");
  };
  const named = v2
    ? d.host ? `${list(d.schemes).includes("https") || !d.schemes ? "https" : d.schemes[0]}://${d.host}${text(d.basePath).replace(/\/$/, "")}` : text(d.basePath).replace(/\/$/, "")
    : serverUrl(d.servers);
  const base = absolute(named);

  const schemes = (v2 ? d.securityDefinitions : d.components?.securitySchemes) ?? {};
  const unsupported = new Set<string>();
  let needsAuth = false;
  const authFor = (op: any): Auth => {
    const wanted = list(op.security ?? d.security);
    // An empty requirement means auth is optional, but offering it is more useful.
    for (const name of wanted.flatMap((w) => Object.keys(w))) {
      const s = deref(schemes[name]);
      const scheme = text(s.scheme).toLowerCase();
      needsAuth = true;
      if (s.type === "basic" || scheme === "basic") return basic("", "");
      if (scheme === "digest") return digest("", "");
      // An OAuth token is sent as a bearer token too.
      if (scheme === "bearer" || s.type === "oauth2" || s.type === "openIdConnect") return bearer("");
      if (s.type === "apiKey" && s.in !== "cookie") return apikey(text(s.name), "", s.in);
      unsupported.add(name);
    }
    return emptyAuth();
  };

  const build = (path: string, method: string, item: any, op: any): Req => {
    const byKey = new Map<string, any>();
    for (const p of [...list(item.parameters), ...list(op.parameters)].map((p) => deref(p))) byKey.set(`${p.in}:${p.name}`, p);
    const params = [...byKey.values()];
    const example = (p: any) => {
      const v = p.example ?? firstExample(p) ?? sample(p.schema ?? p);
      return Array.isArray(v) ? v.map(text).join(",") : text(v);
    };
    const own = v2 ? "" : serverUrl(op.servers ?? item.servers);
    let url = (own ? absolute(own) : base) + path;
    for (const p of params.filter((p) => p.in === "path")) {
      // Only documented examples; otherwise leave {id} visible.
      const v = p.example ?? firstExample(p) ?? deref(p.schema).example ?? p["x-example"];
      if (v !== undefined) url = url.replaceAll(`{${p.name}}`, encodeURIComponent(text(v)));
    }
    let req = emptyReq({ method: method.toUpperCase(), url, auth: authFor(op), notes: text(op.description) });
    req.headers = params.filter((p) => p.in === "header" && !/^(authorization|content-type|accept)$/i.test(p.name)).map((p) => row(p.name, example(p), !!p.required));
    const query = params.filter((p) => p.in === "query").map((p) => row(p.name, example(p), !!p.required));
    if (query.length) req = withParams(req, query);

    const fields = (schema: any) => {
      const s = deref(schema);
      const value = sample(s) ?? {};
      return Object.entries<any>(s.properties ?? {}).map(([k, v]) => {
        const p = deref(v);
        const file = p.format === "binary" || p.type === "file" || p.contentMediaType !== undefined;
        return { ...row(k, file ? "" : text(value[k]), true), ...(file ? { file } : {}) };
      });
    };
    if (v2) {
      const body = params.find((p) => p.in === "body");
      const form = params.filter((p) => p.in === "formData");
      if (body) req.body = { type: "json", text: JSON.stringify(sample(body.schema), null, 2), fields: [] };
      else if (form.length) {
        const multi = list(op.consumes ?? d.consumes).includes("multipart/form-data") || form.some((p) => p.type === "file");
        req.body = {
          type: multi ? "multipart" : "form", text: "",
          fields: form.map((p) => ({ ...row(p.name, p.type === "file" ? "" : example(p), !!p.required), ...(p.type === "file" ? { file: true } : {}) })),
        };
      }
    } else {
      const content = deref(op.requestBody).content ?? {};
      const types = Object.keys(content);
      const mime = types.find((t) => /json/i.test(t)) ?? types[0];
      if (mime) {
        const media = content[mime];
        if (/urlencoded/i.test(mime)) req.body = { type: "form", text: "", fields: fields(media.schema) };
        else if (/multipart/i.test(mime)) req.body = { type: "multipart", text: "", fields: fields(media.schema) };
        else {
          const v = firstExample(media) ?? (/json/i.test(mime) ? sample(media.schema) : "");
          req.body = { type: textType(mime), text: typeof v === "string" && !/json/i.test(mime) ? v : JSON.stringify(v, null, 2), fields: [] };
          if (mime.toLowerCase() !== "application/json") req.headers.push(row("Content-Type", mime));
        }
      }
    }
    return req;
  };

  const groups = new Map<string, NewNode[]>();
  const loose: NewNode[] = [];
  for (const [path, rawItem] of Object.entries<any>(d.paths)) {
    const item = deref(rawItem);
    for (const verb of VERBS) {
      const op = item[verb];
      if (!op) continue;
      const node: NewNode = {
        kind: "request",
        name: text(op.summary) || text(op.operationId) || `${verb.toUpperCase()} ${path}`,
        request: build(path, verb, item, op),
      };
      const tag = text(list(op.tags)[0]);
      if (!tag) loose.push(node);
      else groups.set(tag, [...(groups.get(tag) ?? []), node]);
    }
  }
  if (!/^https?:\/\//i.test(base)) notes.push("The spec doesn't name a server, so add the host to each URL.");
  else if (!named) notes.push(`The spec doesn't name a server, so its requests go to ${new URL(base).host}, where it came from.`);
  if (needsAuth) notes.push("Specs don't include credentials, so add yours under Auth.");
  if (unsupported.size) notes.push(`Not supported, so left out: ${[...unsupported].join(", ")} auth.`);
  return {
    source: v2 ? "Swagger 2 Spec" : "OpenAPI Spec",
    nodes: [folder(text(d.info?.title), [...[...groups].map(([n, c]) => folder(n, c)), ...loose])],
    notes,
  };
}
