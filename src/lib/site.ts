import type { NewNode, TreeNode } from "./types";

const urls = (n: TreeNode | NewNode): string[] => (n.kind === "request" ? [n.request.url.trim()] : n.children.flatMap(urls));

/** The host most of a project's requests go to. Ones that only exist on this machine or network don't count. */
export function siteOf(project: TreeNode | NewNode): string | null {
  const uses = new Map<string, number>();
  for (const url of urls(project)) {
    try {
      const host = new URL(/^https?:\/\//i.test(url) ? url : `https://${url}`).hostname;
      if (/^[a-z0-9.-]+\.[a-z][a-z0-9-]*$/.test(host) && !/\.(local|internal|localhost|test|example|lan)$/.test(host)) uses.set(host, (uses.get(host) ?? 0) + 1);
    } catch {
      // Not a full URL yet.
    }
  }
  return [...uses].reduce<[string, number] | null>((best, u) => (best && best[1] >= u[1] ? best : u), null)?.[0] ?? null;
}
