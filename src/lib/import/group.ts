import type { NewNode } from "../types";

/** A shorter list is easy enough to read as it is. */
const LONG = 10;

const title = (s: string) =>
  s.replace(/([a-z\d])([A-Z])/g, "$1 $2").split(/[-_.\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");

/** The parts of a URL's path that say what it's about: /api/v1/customers/{id} → customers */
function parts(url: string): string[] {
  const path = url.replace(/^[a-z]+:\/\//i, "").replace(/^[^/]*/, "").split(/[?#]/)[0];
  return path.split("/").map((p) => p.replace(/\.(json|xml)$/i, "")).filter((p) => p && !/^(api|rest|v\d[\w.]*|\d+|[{:].*|.*[{}].*)$/i.test(p));
}

function group(project: NewNode): NewNode {
  if (project.kind !== "folder" || project.children.length <= LONG) return project;
  const requests = project.children.flatMap((n) => (n.kind === "request" ? [{ node: n, path: parts(n.request.url) }] : []));
  // It already has folders, and those beat a guess.
  if (requests.length < project.children.length) return project;
  // What every path starts with says nothing about any of them.
  let shared = 0;
  while (requests.every((r) => r.path[shared] && r.path[shared].toLowerCase() === requests[0].path[shared].toLowerCase())) shared++;

  const groups = new Map<string, { name: string; children: NewNode[] }>();
  const loose: NewNode[] = [];
  for (const { node, path } of requests) {
    const name = title(path[shared] ?? "");
    if (!name) loose.push(node);
    else if (groups.has(name.toLowerCase())) groups.get(name.toLowerCase())!.children.push(node);
    else groups.set(name.toLowerCase(), { name, children: [node] });
  }
  const folders = [...groups.values()].filter((g) => g.children.length > 1);
  if (folders.length < 2) return project;
  const alone = [...groups.values()].filter((g) => g.children.length === 1).flatMap((g) => g.children);
  return { ...project, children: [...folders.map((g): NewNode => ({ kind: "folder", ...g })), ...alone, ...loose] };
}

/** Projects that are one long list, sorted into folders by path. Null if there are none. */
export function groupByPath(projects: NewNode[]): NewNode[] | null {
  const out = projects.map(group);
  return out.some((p, i) => p !== projects[i]) ? out : null;
}
