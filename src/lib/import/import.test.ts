import { describe, expect, it } from "vitest";
import { emptyAuth, row, type NewNode, type Req } from "../types";
import { count, importTexts } from "./index";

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
