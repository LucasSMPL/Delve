import { describe, expect, it } from "vitest";
import { emptyAuth, row, type NewNode, type Req } from "../types";
import { count, importTexts } from "./index";
import { emptyReq } from "../types";
import { groupByPath } from "./group";
import { linkUrl, looksLikeLink, tokenHeader } from "./link";

const run = (...docs: unknown[]) => importTexts(docs.map((d) => (typeof d === "string" ? d : JSON.stringify(d))));
function find(nodes: NewNode[], name: string): Req {
  for (const n of nodes) {
    if (n.kind === "request" && n.name === name) return n.request;
    if (n.kind === "folder") {
      try {
        return find(n.children, name);
      } catch { /* keep looking */ }
    }
  }
  throw new Error(`no ${name}`);
}

const postman = {
  info: { name: "Shop", schema: "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
  auth: { type: "bearer", bearer: [{ key: "token", value: "{{token}}" }] },
  variable: [{ key: "base", value: "https://{{host}}/v1" }, { key: "host", value: "dev.shop.co" }],
  item: [
    { name: "Orders", item: [
      { name: "List", request: { method: "GET", header: [{ key: "X-A", value: "1", disabled: true }], url: { raw: "{{base}}/orders/:id?limit=5", query: [{ key: "limit", value: "5" }, { key: "page", value: "2", disabled: true }], variable: [{ key: "id", value: "42" }] } } },
      { name: "Create", event: [{ listen: "test", script: { exec: ["pm.test()"] } }], request: { method: "POST", auth: { type: "noauth" }, body: { mode: "raw", raw: '{"a":"{{nope}}"}', options: { raw: { language: "json" } } }, url: "{{base}}/orders" } },
    ] },
    { name: "Upload", request: { method: "POST", auth: { type: "awsv4" }, body: { mode: "formdata", formdata: [{ key: "f", type: "file", src: "/tmp/a" }, { key: "n", value: "1" }] }, url: { raw: "{{base}}/up" } } },
  ],
};

describe("postman", () => {
  it("fills variables, inherits auth and keeps disabled rows", () => {
    const r = run(postman);
    expect(count(r.nodes)).toEqual({ requests: 3, folders: 2 });
    const l = find(r.nodes, "List");
    expect(l.url).toBe("https://dev.shop.co/v1/orders/42?limit=5");
    expect(l.params).toEqual([row("limit", "5"), row("page", "2", false)]);
    expect(l.auth).toMatchObject({ type: "bearer", token: "{{token}}" });
    expect(find(r.nodes, "Create").auth).toEqual(emptyAuth());
    expect(find(r.nodes, "Upload").body.fields[0]).toEqual({ ...row("f", "/tmp/a"), file: true });
    expect(r.notes.join(" ")).toMatch(/\{\{token\}\}, \{\{nope\}\}.*awsv4.*Scripts/);
  });
  it("uses an environment exported next to it", () => {
    const env = { name: "prod", values: [{ key: "host", value: "shop.co", enabled: true }, { key: "token", value: "T" }], _postman_variable_scope: "environment" };
    const r = run(env, postman);
    expect(find(r.nodes, "List").url).toMatch("https://shop.co/v1/");
    expect(find(r.nodes, "List").auth.token).toBe("T");
    expect(() => run(env)).toThrow(/together with its collection/);
  });
});

describe("openapi", () => {
  const spec = `
openapi: 3.0.3
info: { title: Pets }
servers: [{ url: "https://{env}.pets.co/v2/", variables: { env: { default: api } } }]
security: [{ key: [] }]
paths:
  /pets/{id}:
    parameters: [{ name: id, in: path, required: true, schema: { type: string } }]
    get:
      summary: Get a pet
      tags: [Pets]
      parameters:
        - { name: full, in: query, schema: { type: boolean } }
        - { name: v, in: query, required: true, example: 3, schema: { type: integer } }
  /pets:
    post:
      operationId: createPet
      security: [{ oauth: [write] }]
      requestBody:
        content:
          application/json:
            schema: { $ref: "#/components/schemas/Pet" }
components:
  securitySchemes:
    key: { type: apiKey, in: header, name: X-Key }
    oauth: { type: oauth2, flows: {} }
  schemas:
    Pet:
      type: object
      properties:
        id: { type: integer, readOnly: true }
        name: { type: string, example: Rex }
        kind: { type: string, enum: [dog, cat] }
        parent: { $ref: "#/components/schemas/Pet" }
        tags: { type: array, items: { type: string } }
`;
  it("reads YAML, refs, recursion and auth", () => {
    const r = run(spec);
    const g = find(r.nodes, "Get a pet");
    expect(g.url).toBe("https://api.pets.co/v2/pets/{id}?v=3");
    expect(g.params).toEqual([row("full", "false", false), row("v", "3")]);
    expect(g.auth).toMatchObject({ type: "apikey", key: "X-Key", in: "header" });
    const c = find(r.nodes, "createPet");
    expect(JSON.parse(c.body.text)).toEqual({ name: "Rex", kind: "dog", parent: null, tags: [""] });
    expect(c.auth.type).toBe("bearer");
  });
  it("reads Swagger 2", () => {
    const r = run({ swagger: "2.0", info: { title: "Old" }, host: "old.co", basePath: "/api", schemes: ["http"], paths: { "/a": { post: { summary: "A", parameters: [{ in: "body", name: "b", schema: { type: "object", properties: { n: { type: "number" } } } }] } } } });
    const a = find(r.nodes, "A");
    expect(a.url).toBe("http://old.co/api/a");
    expect(JSON.parse(a.body.text)).toEqual({ n: 0 });
  });
});

describe("others", () => {
  it("insomnia v4", () => {
    const r = run({ _type: "export", __export_format: 4, resources: [
      { _id: "w", _type: "workspace", name: "W" },
      { _id: "e", _type: "environment", parentId: "w", data: { url: "https://a.co", o: { k: "v" } } },
      { _id: "g", _type: "request_group", parentId: "w", name: "G" },
      { _id: "r", _type: "request", parentId: "g", name: "R", method: "POST", url: "{{ _.url }}/x", parameters: [{ name: "k", value: "{{ _.o.k }}" }], body: { mimeType: "application/json", text: "{}" }, authentication: { type: "bearer", token: "t" } },
    ] });
    expect(find(r.nodes, "R")).toMatchObject({ url: "https://a.co/x?k=v", body: { type: "json" }, auth: { token: "t" } });
  });
  it("keeps digest auth from every app", () => {
    const want = { type: "digest", username: "u", password: "p" };
    const auth = { type: "digest", digest: [{ key: "username", value: "u" }, { key: "password", value: "p" }, { key: "algorithm", value: "MD5" }] };
    expect(find(run({ ...postman, item: [{ name: "D", request: { method: "GET", auth, url: "a.co" } }] }).nodes, "D").auth).toMatchObject(want);
    const insomnia = { _type: "export", __export_format: 4, resources: [{ _id: "w", _type: "workspace", name: "W" }, { _id: "r", _type: "request", parentId: "w", name: "D", method: "GET", url: "a.co", authentication: want }] };
    expect(find(run(insomnia).nodes, "D").auth).toMatchObject(want);
    const bruno = { name: "B", version: "1", items: [{ type: "http", name: "D", request: { url: "a.co", method: "GET", auth: { mode: "digest", digest: { username: "u", password: "p" } } } }] };
    expect(find(run(bruno).nodes, "D").auth).toMatchObject(want);
    const openapi = { openapi: "3.0.0", info: { title: "O" }, servers: [{ url: "https://a.co" }], components: { securitySchemes: { d: { type: "http", scheme: "digest" } } }, security: [{ d: [] }], paths: { "/a": { get: { summary: "D" } } } };
    expect(find(run(openapi).nodes, "D").auth.type).toBe("digest");
  });
  it("insomnia v5", () => {
    const r = run(`
type: collection.insomnia.rest/5.0
name: Five
collection:
  - name: F
    children:
      - { name: R, url: "{{ _.host }}/r", method: GET, headers: [{ name: A, value: b, disabled: true }] }
environments: { data: { host: "https://base" }, subEnvironments: [{ name: Prod, data: { host: "https://prod" } }] }
`);
    expect(find(r.nodes, "R")).toMatchObject({ url: "https://prod/r", headers: [row("A", "b", false)] });
  });
  it("bruno", () => {
    const r = run({ name: "B", version: "1", items: [{ type: "folder", name: "F", items: [{ type: "http", name: "R", request: { url: "{{h}}/u/:id?a=1", method: "GET", params: [{ name: "a", value: "1", type: "query", enabled: true }, { name: "id", value: "7", type: "path", enabled: true }], headers: [], body: { mode: "none" }, auth: { mode: "inherit" } } }] }], environments: [{ name: "L", variables: [{ name: "h", value: "http://localhost:1", enabled: true }] }], root: { request: { auth: { mode: "bearer", bearer: { token: "x" } } } } });
    expect(find(r.nodes, "R")).toMatchObject({ url: "http://localhost:1/u/7?a=1", auth: { type: "bearer", token: "x" } });
  });
  it("har, curl and nonsense", () => {
    expect(find(run({ log: { entries: [{ request: { method: "GET", url: "https://a.co/b?c=1", headers: [{ name: ":path", value: "/" }, { name: "x", value: "y" }] } }] } }).nodes, "a.co/b").headers).toEqual([row("x", "y")]);
    expect(count(run("curl https://a.co").nodes).requests).toBe(1);
    expect(() => run({ hello: 1 })).toThrow(/doesn't recognize/);
    expect(() => run("just words")).toThrow(/doesn't recognize/);
  });
});

describe("links", () => {
  const spec = (over: object) => JSON.stringify({ openapi: "3.0.0", info: { title: "T" }, paths: { "/a/{id}": { get: {} } }, ...over });
  const url = (r: any) => r.nodes[0].children[0].request.url;

  it("tells a link from anything else you can paste", () => {
    for (const s of ["https://a.com/v1/docs/openapi", " http://localhost:3000/spec.json\n", "api.a.com/openapi.yaml", "localhost:3000/x"]) expect(looksLikeLink(s)).toBe(true);
    for (const s of ["curl https://a.com", "{}", "openapi: 3.0.0", "openapi: 3.0.0\nx: https://a.com/", "hello"]) expect(looksLikeLink(s)).toBe(false);
    expect(linkUrl("api.a.com/x")).toBe("https://api.a.com/x");
    expect(linkUrl("localhost:3000/x")).toBe("http://localhost:3000/x");
    expect(linkUrl("https://github.com/o/r/blob/main/a/b.yaml")).toBe("https://raw.githubusercontent.com/o/r/main/a/b.yaml");
  });

  it("sends a token the way it was written", () => {
    expect(tokenHeader(" abc ")).toEqual(["Authorization", "Bearer abc"]);
    expect(tokenHeader("Bearer abc")).toEqual(["Authorization", "Bearer abc"]);
    expect(tokenHeader("X-API-Key: abc")).toEqual(["X-API-Key", "abc"]);
    expect(tokenHeader("  ")).toBe(null);
  });

  it("finds the server from the link when the spec leaves it out", () => {
    const from = "https://api.a.com/v1/docs/openapi";
    expect(url(importTexts([spec({ servers: [{ url: "/v1/" }] })], from))).toBe("https://api.a.com/v1/a/{id}");
    expect(url(importTexts([spec({ servers: [{ url: "https://b.com" }] })], from))).toBe("https://b.com/a/{id}");
    const bare = importTexts([spec({})], from);
    expect(url(bare)).toBe("https://api.a.com/a/{id}");
    expect(bare.notes[0]).toContain("api.a.com");
    expect(url(importTexts([`{"success":true,"data":${spec({})}}`], from))).toBe("https://api.a.com/a/{id}");
    expect(url(importTexts([spec({ servers: [{ url: "/v1" }] })]))).toBe("/v1/a/{id}");
  });
});

describe("grouping by path", () => {
  const project = (...urls: string[]) => ({ kind: "folder" as const, name: "P", children: urls.map((u) => ({ kind: "request" as const, name: u, request: emptyReq({ url: `https://a.com${u}` }) })) });
  const shape = (nodes: any) => nodes?.[0].children.map((n: any) => (n.kind === "folder" ? `${n.name} ${n.children.length}` : n.name));
  const many = ["/api/v1/customers", "/api/v1/customers/{id}", "/api/v1/customers/{id}/cards?x=/no", "/api/v1/payment_intents", "/api/v1/payment_intents/{id}", "/api/v1/Orders.json", "/api/v1/orders/5", "/api/v1/apiKeys", "/api/v1/apiKeys/:id", "/api/v1/balance", "/api/v1/"];

  it("sorts a long list and leaves single requests out", () => {
    expect(shape(groupByPath([project(...many)]))).toEqual(["Customers 3", "Payment Intents 2", "Orders 2", "Api Keys 2", "/api/v1/balance", "/api/v1/"]);
  });
  it("looks past what every path shares", () => {
    expect(shape(groupByPath([project(...many.slice(0, 10).map((u) => `/store${u}`), "/store/x")]))?.[0]).toBe("Customers 3");
  });
  it("leaves short lists, existing folders and single topics alone", () => {
    expect(groupByPath([project(...many.slice(0, 10))])).toBe(null);
    const p = project(...many);
    expect(groupByPath([{ ...p, children: [...p.children, { kind: "folder", name: "F", children: [] }] }])).toBe(null);
    expect(groupByPath([project(...Array.from({ length: 12 }, (_, i) => `/users/{id}/${i}`))])).toBe(null);
  });
});
