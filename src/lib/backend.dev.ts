/** In-memory backend for developing the UI in a browser. */
import { emptyReq } from "./types";
import { withUrl } from "./url";

const file = (id: string) => id.split("/").pop()!;
const r = (id: string, name: string, method: string, url: string, over = {}) => ({
  kind: "request", id, name, request: { ...withUrl(emptyReq({ method }), url), ...over },
});
const tree: any[] = new URLSearchParams(location.search).has("empty") ? [] : [
  { kind: "folder", id: "GitHub API", name: "GitHub API", icon: "globe", color: "blue", children: [
    { kind: "folder", id: "GitHub API/Search", name: "Search", children: [
      r("GitHub API/Search/a.json", "Search repositories", "GET", "https://api.github.com/search/repositories?q=tauri&sort=stars&order=desc&per_page=5"),
    ] },
    { kind: "folder", id: "GitHub API/Issues", name: "Issues", children: [
      r("GitHub API/Issues/a.json", "List issues", "GET", "https://api.github.com/repos/tauri-apps/tauri/issues"),
      r("GitHub API/Issues/b.json", "Create an issue", "POST", "https://api.github.com/repos/tauri-apps/tauri/issues", { body: { type: "json", text: '{\n  "labels": ["type: bug"]\n}', fields: [] } }),
      r("GitHub API/Issues/c.json", "Unlock an issue", "DELETE", "https://api.github.com/repos/tauri-apps/tauri/issues/1/lock"),
    ] },
  ] },
  { kind: "folder", id: "Stripe", name: "Stripe", children: [r("Stripe/a.json", "List customers", "GET", "https://api.stripe.com/v1/customers")] },
];
let settings: any = { layout: "side", followRedirects: true, verifyTls: true, siteIcons: true, projectsDir: "/Users/you/Delve" };
const state: Record<string, unknown> = {};

function kids(parent: string): any[] {
  if (!parent) return tree;
  let list = tree;
  let node: any;
  const parts = parent.split("/");
  for (let i = 0; i < parts.length; i++) {
    node = list.find((n) => n.id === parts.slice(0, i + 1).join("/"));
    list = node.children;
  }
  return list;
}
const parentOf = (id: string) => id.split("/").slice(0, -1).join("/");
const rebase = (n: any, id: string): any => ({ ...n, id, ...(n.children ? { children: n.children.map((c: any) => rebase(c, `${id}/${file(c.id)}`)) } : {}) });
const join = (p: string, f: string) => (p ? `${p}/${f}` : f);
const add = (parent: string, n: any): string => {
  const id = join(parent, n.kind === "folder" ? n.name : `${n.name}.json`);
  kids(parent).push({ ...n, id, ...(n.children ? { children: [] } : {}) });
  for (const c of n.children ?? []) add(id, c);
  return id;
};
const take = (id: string) => {
  const l = kids(parentOf(id));
  return l.splice(l.findIndex((n) => n.id === id), 1)[0];
};

// Stand-ins: a black logo with nothing behind it, and a colored tile.
const logo = (site: string) => {
  const art = site.includes("github") ? '<circle cx="16" cy="16" r="15"/>' : '<rect width="32" height="32" rx="6" fill="#635bff"/><path d="M9 21q14 3 13-9" stroke="#fff" stroke-width="4" fill="none"/>';
  return `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">${art}</svg>`)}`;
};

const commands: Record<string, (a: any) => unknown> = {
  get_settings: () => settings,
  set_settings: (a) => void (settings = a.settings),
  load_state: (a) => state[a.key] ?? null,
  save_state: (a) => void (state[a.key] = a.value),
  load_tree: () => structuredClone(tree),
  create_folder: (a) => add(a.parent, { kind: "folder", name: a.name, children: [], ...a.look }),
  set_look: (a) => void Object.assign(kids(parentOf(a.id)).find((n) => n.id === a.id), a.look),
  preview_icon: async (a) => {
    await new Promise((ok) => setTimeout(ok, 300));
    return logo(a.site);
  },
  find_icon: async (a) => {
    await new Promise((ok) => setTimeout(ok, 300));
    const n = kids("").find((n) => n.id === a.id);
    Object.assign(n, { site: a.site, favicon: logo(a.site), icon: n.icon ?? "site" });
  },
  create_request: (a) => add(a.parent, { kind: "request", name: a.name, request: a.request }),
  save_request: (a) => void (kids(parentOf(a.id)).find((n) => n.id === a.id).request = a.request),
  import_nodes: (a) => a.nodes.map((n: any) => add("", n)),
  rename_node: (a) => {
    const l = kids(parentOf(a.id));
    const i = l.findIndex((n) => n.id === a.id);
    const id = join(parentOf(a.id), l[i].kind === "folder" ? a.name : `${a.name}.json`);
    l[i] = { ...rebase(l[i], id), name: a.name };
    return id;
  },
  move_node: (a) => {
    const n = take(a.id);
    const l = kids(a.parent);
    const id = join(a.parent, file(a.id));
    const at = l.findIndex((x) => x.id === a.before);
    l.splice(at < 0 ? l.length : at, 0, rebase(n, id));
    return id;
  },
  delete_node: (a) => void take(a.id),
  mcp_path: () => "/Applications/Delve.app/Contents/MacOS/Delve",
  list_agents: () => [
    { name: "claude-code", connected: true, seen: Date.now() },
    { name: "cursor-vscode", connected: false, seen: Date.now() - 2 * 3600e3 },
  ],
  connect_cursor: () => undefined,
  copy_text: (a) => navigator.clipboard.writeText(a.text),
  send_request: async (a) => {
    await new Promise((ok) => setTimeout(ok, 400));
    if (a.request.url.includes("fail")) throw { title: "Couldn't find that host", detail: "nodename nor servname provided, or not known" };
    const post = a.request.method === "POST";
    const text = post
      ? '{"message":"Validation Failed","errors":[{"resource":"Issue","code":"missing_field","field":"title"}],"status":"422"}'
      : JSON.stringify({ total_count: 38214, incomplete_results: false, items: Array.from({ length: 5 }, (_, i) => ({ id: 196701619 + i, name: "tauri", private: false, license: null, topics: ["rust", "webview"] })) });
    return {
      status: post ? 422 : 200, statusText: post ? "Unprocessable Entity" : "OK", version: "HTTP/2.0", url: a.request.url,
      headers: [["content-type", "application/json; charset=utf-8"], ["x-ratelimit-remaining", "58"]],
      text, truncated: false, image: null, size: text.length, firstByteMs: 180, totalMs: 214,
    };
  },
};

export async function devCall(cmd: string, args: any = {}) {
  return commands[cmd]?.(structuredClone(args));
}
