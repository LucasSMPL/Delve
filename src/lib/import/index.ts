import { parse as parseYaml } from "yaml";
import { looksLikeCurl, parseCurl } from "../curl";
import { emptyReq, row, type NewNode, type Req } from "../types";
import { titleFor, withUrl } from "../url";
import { importBruno, isBruno } from "./bruno";
import { importInsomnia4, importInsomnia5, isInsomnia4, isInsomnia5 } from "./insomnia";
import { importOpenApi, isOpenApi } from "./openapi";
import { importPostman, isPostman, isPostmanEnv, postmanVars } from "./postman";
import { folder, list, text, textType, type Imported, type Vars } from "./util";

export { count, type Imported } from "./util";

function parse(src: string): any {
  const s = src.replace(/^\uFEFF/, "").trim();
  if (!s) throw new Error("That file is empty.");
  if (s[0] === "{" || s[0] === "[") {
    try {
      return JSON.parse(s);
    } catch {
      /* YAML flow style also starts with a brace */
    }
  }
  try {
    return parseYaml(s, { maxAliasCount: 1000 });
  } catch {
    throw new Error("That file isn't valid JSON or YAML.");
  }
}

const isHar = (d: any) => Array.isArray(d?.log?.entries);
function importHar(d: any): Imported {
  const nodes = d.log.entries.map((e: any): NewNode => {
    const r = e.request ?? {};
    let req: Req = withUrl(emptyReq({ method: text(r.method) || "GET" }), text(r.url));
    // HTTP/2 pseudo-headers and values the client computes itself.
    req.headers = list(r.headers).filter((h) => !/^(:.*|host|content-length|connection|accept-encoding)$/i.test(h.name)).map((h) => row(text(h.name), text(h.value)));
    const post = r.postData;
    if (post) {
      req.body = /urlencoded/.test(post.mimeType) && list(post.params).length
        ? { type: "form", text: "", fields: list(post.params).map((p) => row(text(p.name), text(p.value))) }
        : { type: textType(text(post.mimeType)), text: text(post.text), fields: [] };
    }
    return { kind: "request", name: titleFor(req), request: req };
  });
  return { source: "HAR Recording", nodes: [folder("HAR Import", nodes)], notes: [] };
}

function one(d: any, env: Vars, from?: string): Imported[] {
  if (isPostman(d)) return [importPostman(d, env)];
  // Postman's "Export data" dump holds everything in one file.
  if (Array.isArray(d?.collections) && d.collections.some(isPostman)) {
    return d.collections.filter(isPostman).map((c: any) => importPostman(c, env));
  }
  if (isOpenApi(d)) return [importOpenApi(d, from)];
  // Some APIs answer everything as { success, data }, their spec too.
  if (isOpenApi(d?.data)) return [importOpenApi(d.data, from)];
  if (isInsomnia4(d)) return [importInsomnia4(d)];
  if (isInsomnia5(d)) return [importInsomnia5(d)];
  if (isBruno(d)) return [importBruno(d)];
  if (isHar(d)) return [importHar(d)];
  // Postman's API wraps the collection once more.
  if (isPostman(d?.collection)) return [importPostman(d.collection, env)];
  if (Array.isArray(d?.requests) && d.order) throw new Error("That's Postman's old v1 format. Export it again as Collection v2.1.");
  throw new Error("Delve doesn't recognize that file. It reads Postman, OpenAPI, Swagger, Insomnia, Bruno and HAR exports.");
}

/** Files are read together so a Postman environment can fill in its collection. `from` is the link they came from. */
export function importTexts(sources: string[], from?: string): Imported {
  if (sources.length === 1 && looksLikeCurl(sources[0])) {
    const request = parseCurl(sources[0]);
    return { source: "cURL Command", nodes: [folder("cURL Import", [{ kind: "request", name: titleFor(request), request }])], notes: [] };
  }
  const docs = sources.map(parse);
  const env: Vars = new Map();
  const rest = docs.filter((d) => {
    if (isPostmanEnv(d)) postmanVars(d, env);
    return !isPostmanEnv(d);
  });
  if (!rest.length) throw new Error("That's a Postman environment. Choose it together with its collection to fill in the values.");
  const parts = rest.flatMap((d) => one(d, env, from));
  return {
    source: [...new Set(parts.map((p) => p.source))].join(", "),
    nodes: parts.flatMap((p) => p.nodes),
    notes: [...new Set(parts.flatMap((p) => p.notes))],
  };
}
