import { toast as sonner } from "sonner";
import type { Agent } from "../components/AgentIcon";
import { create } from "zustand";
import { backend, type Failure, type Res, type Settings } from "./backend";
import { buildWire } from "./build";
import { langOf, toCode, type Lang } from "./code";
import { looksLikeCurl, parseCurl } from "./curl";
import { shortVersion } from "./format";
import { followLink } from "./links";
import { nextLook, type Look } from "./look";
import { emptyReq, normalizeReq, type NewNode, type Req, type TreeNode } from "./types";
import { siteOf } from "./site";
import { titleFor } from "./url";

export type Section = "params" | "headers" | "body" | "auth" | "notes";

export interface Tab {
  key: string;
  /** File in the projects folder, or null while unsaved. */
  id: string | null;
  name: string;
  draft: Req;
  /** What's on disk, to tell whether there are changes. For a followed link, the request it opened with. */
  saved: Req | null;
  /** The file changed while this tab had unsaved changes. */
  outside?: boolean;
  section: Section;
  sentAt?: number;
  res?: Res;
  failure?: Failure;
}

export interface HistoryItem {
  at: number;
  name: string;
  req: Req;
  status: number | null;
  ms: number | null;
}

export type Dialog =
  | { kind: "palette" }
  | { kind: "settings" }
  | { kind: "save"; key: string; thenClose?: boolean }
  | { kind: "close"; key: string }
  | { kind: "conflict"; key: string; thenClose?: boolean }
  /** A new project, or the look of an existing one. */
  | { kind: "project"; id?: string; importing?: boolean; files?: File[] };

interface State {
  ready: boolean;
  settings: Settings;
  tree: TreeNode[];
  tabs: Tab[];
  active: string;
  open: Record<string, boolean>;
  sidebar: boolean;
  side: "projects" | "history";
  split: number;
  history: HistoryItem[];
  dialog: Dialog | null;
  renaming: string | null;
  update: { version: string; state: "found" | "installing" | "ready"; done: number } | null;
}

export const useStore = create<State>(() => ({
  ready: false,
  settings: { layout: "side", followRedirects: true, verifyTls: true, siteIcons: false, checkUpdates: false, copyAs: "curl", projectsDir: "" },
  tree: [],
  tabs: [],
  active: "",
  open: {},
  sidebar: true,
  side: "projects",
  split: 0.5,
  history: [],
  dialog: null,
  renaming: null,
  update: null,
}));

const get = useStore.getState;
const set = useStore.setState;
const HISTORY_LIMIT = 100;

const same = (a: Req, b: Req) => JSON.stringify(a) === JSON.stringify(b);
const BLANK = emptyReq();
export const isDirty = (t: Tab) => !same(t.draft, t.saved ?? BLANK);
/** An untouched new tab, which the next request can take over. */
const isBlank = (t?: Tab) => !!t && !t.id && !t.draft.url && !isDirty(t) && !t.res && !t.sentAt;
export const activeTab = (s: State) => s.tabs.find((t) => t.key === s.active);
export const parentOf = (id: string) => id.split("/").slice(0, -1).join("/");
export const tabName = (t: Tab) => t.name || titleFor(t.draft);

export function findNode(nodes: TreeNode[], id: string): TreeNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    if (n.kind === "folder" && id.startsWith(`${n.id}/`)) return findNode(n.children, id);
  }
}

export function allRequests(nodes: TreeNode[], path: string[] = []): { node: TreeNode & { kind: "request" }; path: string[] }[] {
  return nodes.flatMap((n) => (n.kind === "request" ? [{ node: n, path }] : allRequests(n.children, [...path, n.name])));
}

export function allFolders(nodes: TreeNode[], depth = 0): { id: string; name: string; depth: number }[] {
  return nodes.flatMap((n) => (n.kind === "folder" ? [{ id: n.id, name: n.name, depth }, ...allFolders(n.children, depth + 1)] : []));
}

const message = (e: unknown) => (typeof e === "string" ? e : e instanceof Error ? e.message : ((e as Failure)?.title ?? "Something went wrong"));
/** The text is the id, so repeating an action refreshes its toast instead of stacking copies. */
export const toast = {
  success: (text: string) => void sonner.success(text, { id: text }),
  warning: (text: string) => void sonner.warning(text, { id: text }),
  error: (text: string) => void sonner.error(text, { id: text, duration: 6000 }),
};
/** Our own changes in progress. While a rename is half done, a tab's id and its file disagree. */
let busy = 0;
let changes = 0;
async function attempt<T>(f: () => Promise<T>): Promise<T | undefined> {
  busy++;
  changes++;
  try {
    return await f();
  } catch (e) {
    toast.error(message(e));
  } finally {
    busy--;
  }
}

const clean = (n: any): TreeNode =>
  n.kind === "folder" ? { ...n, children: n.children.map(clean) } : { ...n, request: normalizeReq(n.request) };

const patch = (key: string, f: (t: Tab) => Partial<Tab>) => set((s) => ({ tabs: s.tabs.map((t) => (t.key === key ? { ...t, ...f(t) } : t)) }));
const newKey = () => crypto.randomUUID();
const makeTab = (over: Partial<Tab> = {}): Tab => {
  const draft = over.draft ?? emptyReq();
  return { key: newKey(), id: null, name: "", draft, saved: null, section: draft.body.type !== "none" ? "body" : "params", ...over };
};

/** Match open tabs to the files again: pick up outside edits, but never over unsaved changes. */
export function reconcile(tabs: Tab[], tree: TreeNode[], before: TreeNode[] = []): Tab[] {
  return tabs.map((t) => {
    if (!t.id) return t;
    let n = findNode(tree, t.id);
    if (n?.kind !== "request") {
      // Renamed or moved by something else: look for the same request under a new path.
      const fresh = allRequests(tree).map((r) => r.node).filter((r) => !findNode(before, r.id) && t.saved && same(r.request, t.saved));
      n = fresh.find((r) => r.name === t.name) ?? fresh[0];
    }
    if (n?.kind !== "request") return { ...t, id: null, saved: null, outside: false };
    const mine = isDirty(t) && !same(t.draft, n.request);
    const outside = mine && (!!t.outside || !t.saved || !same(t.saved, n.request));
    return { ...t, id: n.id, name: n.name, saved: n.request, draft: mine ? t.draft : n.request, outside };
  });
}

/** Projects whose site was already asked for since launch, so one that doesn't answer isn't asked again and again. */
const asked = new Set<string>();
let finding = false;
async function findIcons() {
  if (finding) return;
  finding = true;
  try {
    for (;;) {
      const { tree, settings } = get();
      if (!settings.siteIcons) return;
      const next = tree.flatMap((n) => {
        const site = n.kind === "folder" && !n.site ? siteOf(n) : null;
        return site && !asked.has(`${n.id} ${site}`) ? [{ id: n.id, site }] : [];
      })[0];
      if (!next) return;
      asked.add(`${next.id} ${next.site}`);
      // Decoration only: if it fails, the project keeps its icon and nobody needs to hear about it.
      await backend.findIcon(next.id, next.site).then(actions.sync, () => {});
    }
  } finally {
    finding = false;
  }
}

let sessionWrites = false;
export const actions = {
  async start() {
    const settings = await backend.getSettings();
    set({ settings });
    const [session, history] = await Promise.all([backend.loadState<any>("session"), backend.loadState<HistoryItem[]>("history")]);
    let tree: TreeNode[] = [];
    let loaded = true;
    try {
      tree = (await backend.loadTree()).map(clean);
    } catch (e) {
      loaded = false;
      toast.error(message(e));
    }
    let tabs: Tab[] = (session?.tabs ?? []).map((t: any) =>
      makeTab({ key: t.key, id: t.id, name: t.name, section: t.section, outside: t.outside, draft: normalizeReq(t.draft), saved: t.saved ? normalizeReq(t.saved) : null }));
    // If the folder couldn't be read, keep the tabs pointing at their files.
    if (loaded) tabs = reconcile(tabs, tree);
    if (!tabs.length) tabs = [makeTab()];
    const first = Object.fromEntries(tree.slice(0, 1).map((n) => [n.id, true]));
    set({
      ready: true, tree, tabs,
      active: tabs.some((t) => t.key === session?.active) ? session.active : tabs[0].key,
      open: session?.open ?? first,
      sidebar: session?.sidebar ?? true,
      split: session?.split ?? 0.5,
      history: history ?? [],
    });
    sessionWrites = true;
  },

  async refresh() {
    await attempt(async () => {
      const tree = (await backend.loadTree()).map(clean);
      set((s) => ({ tree, tabs: reconcile(s.tabs, tree, s.tree) }));
    });
  },
  /** Something outside this window may have changed the files. */
  async sync() {
    if (busy) return void setTimeout(actions.sync, 200);
    const at = changes;
    try {
      const tree = (await backend.loadTree()).map(clean);
      // We changed something meanwhile, so this tree may already be out of date.
      if (busy || at !== changes) return void setTimeout(actions.sync, 200);
      set((s) => {
        const isNew = tree.filter((n) => n.kind === "folder" && !s.tree.some((o) => o.id === n.id));
        return {
          tree,
          tabs: reconcile(s.tabs, tree, s.tree),
          open: isNew.length ? { ...s.open, ...Object.fromEntries(isNew.map((n) => [n.id, true])) } : s.open,
        };
      });
    } catch (e) {
      toast.error(message(e));
    }
  },

  select: (key: string) => set({ active: key }),
  cycle(step: number) {
    const { tabs, active } = get();
    const i = tabs.findIndex((t) => t.key === active);
    if (tabs.length) set({ active: tabs[(i + step + tabs.length) % tabs.length].key });
  },
  newTab(draft?: Req, name = "", saved: Req | null = null) {
    const t = makeTab({ ...(draft ? { draft } : {}), name, saved });
    set((s) => {
      // Reuse an untouched blank tab rather than leaving it behind.
      const cur = activeTab(s);
      const blank = draft && isBlank(cur);
      return { tabs: blank ? s.tabs.map((x) => (x === cur ? t : x)) : [...s.tabs, t], active: t.key };
    });
    if (!draft) setTimeout(focusUrl);
  },
  /** Open a link from a tab's response. Nothing was typed, so closing it again asks nothing. */
  openLink(key: string, link: string) {
    const from = get().tabs.find((t) => t.key === key);
    if (!from) return;
    const draft = followLink(from.draft, link);
    actions.newTab(draft, "", draft);
  },
  openRequest(id: string) {
    const s = get();
    const has = s.tabs.find((t) => t.id === id);
    if (has) return set({ active: has.key });
    const n = findNode(s.tree, id);
    if (n?.kind !== "request") return;
    const t = makeTab({ id, name: n.name, draft: n.request, saved: n.request });
    const cur = activeTab(s);
    const blank = isBlank(cur);
    set({ tabs: blank ? s.tabs.map((x) => (x === cur ? t : x)) : [...s.tabs, t], active: t.key });
  },
  closeTab(key: string, force = false) {
    const s = get();
    const i = s.tabs.findIndex((t) => t.key === key);
    if (i < 0) return;
    if (!force && isDirty(s.tabs[i])) return set({ dialog: { kind: "close", key }, active: key });
    void backend.closeTab(key);
    let tabs = s.tabs.filter((t) => t.key !== key);
    if (!tabs.length) tabs = [makeTab()];
    set({ tabs, active: s.active === key ? tabs[Math.min(i, tabs.length - 1)].key : s.active });
  },

  edit: (key: string, f: (r: Req) => Req) => patch(key, (t) => ({ draft: f(t.draft) })),
  section: (key: string, section: Section) => patch(key, () => ({ section })),
  /** Returns true when the text was a cURL command and replaced the request. */
  pasteCurl(key: string, text: string): boolean {
    if (!looksLikeCurl(text)) return false;
    try {
      const draft = parseCurl(text);
      patch(key, (t) => ({ draft: { ...draft, notes: t.draft.notes }, section: draft.body.type !== "none" ? "body" : "params" }));
    } catch (e) {
      toast.error(message(e));
    }
    return true;
  },

  async save(key = get().active, thenClose = false, overwrite = false) {
    const tab = () => get().tabs.find((x) => x.key === key);
    if (!tab()) return;
    await attempt(async () => {
      // Look at the file first, in case it changed a moment ago.
      if (tab()?.id) await actions.refresh();
      const t = tab();
      if (!t) return;
      if (!t.id) return set({ dialog: { kind: "save", key, thenClose } });
      if (t.outside && !overwrite) return set({ dialog: { kind: "conflict", key, thenClose } });
      const { id, draft } = t;
      await backend.saveRequest(id, draft);
      patch(key, () => ({ saved: draft, outside: false }));
      if (thenClose) actions.closeTab(key, true);
      await actions.refresh();
    });
  },
  /** Drop this tab's changes and use the file. */
  useFile(key: string, thenClose?: boolean) {
    patch(key, (t) => ({ draft: t.saved ?? t.draft, outside: false }));
    set({ dialog: null });
    if (thenClose) actions.closeTab(key, true);
  },
  /** First save of a new request. `parent` null creates a project with `project` as its name. */
  async saveAs(key: string, name: string, parent: string | null, project: string, thenClose?: boolean) {
    const t = get().tabs.find((x) => x.key === key);
    if (!t) return;
    await attempt(async () => {
      const dir = parent ?? (await backend.createFolder("", project, nextLook(get().tree)));
      const id = await backend.createRequest(dir, name, t.draft);
      patch(key, () => ({ id, name, saved: t.draft }));
      set({ dialog: null });
      actions.reveal(id);
      if (thenClose) actions.closeTab(key, true);
      await actions.refresh();
    });
  },

  async send(key = get().active) {
    const t = get().tabs.find((x) => x.key === key);
    if (!t) return;
    if (!t.draft.url.trim()) return focusUrl();
    const sentAt = Date.now();
    const { draft } = t;
    patch(key, () => ({ sentAt, res: undefined, failure: undefined }));
    const current = () => get().tabs.find((x) => x.key === key)?.sentAt === sentAt;
    let status: number | null = null;
    let ms: number | null = null;
    try {
      const res = await backend.send(key, buildWire(draft), get().settings);
      status = res.status;
      ms = res.totalMs;
      if (current()) patch(key, () => ({ res, sentAt: undefined }));
    } catch (e) {
      const failure = typeof e === "string" ? { title: "Couldn't send that", detail: e } : (e as Failure);
      if (failure.title === "Cancelled") {
        if (current()) patch(key, () => ({ sentAt: undefined }));
        return;
      }
      if (current()) patch(key, () => ({ failure, sentAt: undefined }));
    }
    const item: HistoryItem = { at: sentAt, name: tabName(t), req: draft, status, ms };
    set((s) => ({ history: [item, ...s.history].slice(0, HISTORY_LIMIT) }));
    void attempt(() => backend.saveState("history", get().history));
  },
  cancel(key = get().active) {
    void backend.cancel(key);
    patch(key, () => ({ sentAt: undefined }));
  },
  clearHistory() {
    set({ history: [] });
    void attempt(() => backend.saveState("history", []));
  },
  /** Pick what the copy button copies, and copy it. */
  async copyAs(lang: Lang) {
    if (get().settings.copyAs !== lang) await actions.settings({ copyAs: lang });
    await actions.copyCode();
  },
  async copyCode(req?: Req) {
    const r = req ?? activeTab(get())?.draft;
    if (!r?.url.trim()) {
      toast.warning("Add a URL first");
      if (!req) focusUrl();
      return;
    }
    await attempt(async () => {
      const lang = langOf(get().settings.copyAs);
      await backend.copy(toCode(lang.id, buildWire(r)));
      toast.success(`Copied as ${lang.short}`);
    });
  },
  async connect(agent: Agent) {
    await attempt(async () => {
      if (agent === "cursor") {
        await backend.connectCursor();
        return toast.success("Confirm the install in Cursor");
      }
      const path = await backend.mcpPath();
      const command = `delve -- '${path.replace(/'/g, `'\\''`)}' mcp`;
      await backend.copy({
        claude: `claude mcp add --scope user ${command}`,
        codex: `codex mcp add ${command}`,
        other: JSON.stringify({ mcpServers: { delve: { command: path, args: ["mcp"] } } }, null, 2),
      }[agent]);
      toast.success(agent === "other" ? "Copied. Paste it into your agent's MCP settings." : "Copied. Run it in your terminal.");
    });
  },
  async copy(text: string, what: string) {
    await attempt(async () => {
      await backend.copy(text);
      toast.success(`Copied ${what}`);
    });
  },
  async saveResponse(key: string, name: string) {
    await attempt(() => backend.saveResponse(key, name));
  },

  toggle: (id: string) => set((s) => ({ open: { ...s.open, [id]: !s.open[id] } })),
  /** Expand every folder above `id`. */
  reveal(id: string) {
    const open = { ...get().open };
    for (let p = parentOf(id); p; p = parentOf(p)) open[p] = true;
    set({ open, side: "projects" });
  },
  async saveProject(id: string | undefined, name: string, look: Look) {
    await attempt(async () => {
      if (id) {
        await backend.setLook(id, look);
        set({ dialog: null });
        // Also refreshes the tree.
        return findNode(get().tree, id)?.name === name ? actions.refresh() : actions.rename(id, name);
      }
      const made = await backend.createFolder("", name, look);
      set((s) => ({ dialog: null, sidebar: true, side: "projects", open: { ...s.open, [made]: true } }));
      await actions.refresh();
    });
  },
  async newFolder(parent: string) {
    await attempt(async () => {
      const id = await backend.createFolder(parent, "New Folder");
      await actions.refresh();
      actions.reveal(id);
      set((s) => ({ renaming: id, sidebar: true, open: { ...s.open, [id]: true } }));
    });
  },
  async newRequestIn(parent: string) {
    await attempt(async () => {
      const id = await backend.createRequest(parent, "New Request", emptyReq());
      await actions.refresh();
      actions.reveal(id);
      actions.openRequest(id);
      set({ renaming: id });
    });
  },
  async duplicate(id: string) {
    const n = findNode(get().tree, id);
    if (n?.kind !== "request") return;
    await attempt(async () => {
      const copy = await backend.createRequest(parentOf(id), `${n.name} copy`, n.request);
      await actions.refresh();
      actions.openRequest(copy);
    });
  },
  /** Point open tabs and expanded folders at a node's new path. */
  moved(from: string, to: string) {
    const fix = (id: string) => (id === from ? to : id.startsWith(`${from}/`) ? to + id.slice(from.length) : id);
    set((s) => ({
      tabs: s.tabs.map((t) => (t.id ? { ...t, id: fix(t.id) } : t)),
      open: Object.fromEntries(Object.entries(s.open).map(([k, v]) => [fix(k), v])),
    }));
  },
  async rename(id: string, name: string) {
    set({ renaming: null });
    const n = findNode(get().tree, id);
    if (!name.trim() || !n || n.name === name.trim()) return;
    await attempt(async () => actions.moved(id, await backend.rename(id, name.trim())));
    await actions.refresh();
  },
  async move(id: string, parent: string, before: string | null) {
    await attempt(async () => actions.moved(id, await backend.move(id, parent, before)));
    await actions.refresh();
  },
  async remove(id: string) {
    const n = findNode(get().tree, id);
    await attempt(async () => {
      await backend.remove(id);
      for (const t of get().tabs) {
        if (t.id && (t.id === id || t.id.startsWith(`${id}/`)) && !isDirty(t)) actions.closeTab(t.key, true);
      }
      toast.success(`Moved "${n?.name}" to the Trash`);
    });
    await actions.refresh();
  },
  async importNodes(nodes: NewNode[]) {
    await attempt(async () => {
      const ids = await backend.importNodes(nodes);
      set((s) => ({ dialog: null, sidebar: true, side: "projects", open: { ...s.open, ...Object.fromEntries(ids.map((i) => [i, true])) } }));
      await actions.refresh();
    });
  },

  /** `asked` from the menu or Settings, which want an answer either way. */
  async checkUpdate(asked = false) {
    if (get().update?.state === "installing" || get().update?.state === "ready") return asked ? set({ sidebar: true }) : undefined;
    checkedAt = Date.now();
    try {
      const version = await backend.checkUpdate();
      set((s) => ({ update: version ? { version, state: "found", done: 0 } : null, sidebar: s.sidebar || (asked && !!version) }));
      if (asked && !version) toast.success(`Delve ${shortVersion(await backend.version())} is the latest version`);
    } catch (e) {
      // Being offline is no reason to interrupt anyone.
      if (asked) toast.error(message(e));
    }
  },
  async installUpdate() {
    const { update } = get();
    if (update?.state !== "found") return;
    set({ update: { ...update, state: "installing", done: 0 } });
    try {
      await backend.installUpdate((done) => set((s) => (s.update?.state === "installing" ? { update: { ...s.update, done } } : {})));
      set({ update: { ...update, state: "ready", done: 1 } });
    } catch (e) {
      set({ update });
      toast.error(message(e));
    }
  },
  async restart() {
    // Open tabs are saved a moment after each change.
    await new Promise((ok) => setTimeout(ok, 400));
    await backend.restart();
  },

  async settings(over: Partial<Settings>) {
    const settings = { ...get().settings, ...over };
    await attempt(async () => {
      await backend.setSettings(settings);
      set({ settings });
      if (over.projectsDir) await actions.refresh();
    });
  },
};

export function focusUrl() {
  const el = document.getElementById("url") as HTMLInputElement | null;
  el?.focus();
  el?.select();
}

let checkedAt = 0;
const DAY = 24 * 3600e3;
/** At launch, then at most once a day. */
export const checkDaily = () => void (get().settings.checkUpdates && Date.now() - checkedAt > DAY && actions.checkUpdate());

let timer = 0;
useStore.subscribe((s, old) => {
  if (s.tree !== old.tree || s.settings.siteIcons !== old.settings.siteIcons) void findIcons();
});
useStore.subscribe((s, p) => {
  if (!sessionWrites || (s.tabs === p.tabs && s.active === p.active && s.open === p.open && s.sidebar === p.sidebar && s.split === p.split)) return;
  clearTimeout(timer);
  timer = window.setTimeout(() => {
    const { tabs, active, open, sidebar, split } = get();
    const slim = tabs.map(({ key, id, name, draft, saved, section, outside }) => ({ key, id, name, draft, saved, section, outside }));
    backend.saveState("session", { tabs: slim, active, open, sidebar, split }).catch((e) => toast.error(message(e)));
  }, 300);
});

const last = { id: "", at: 0 };
/** One entry point for menu items and key presses; macOS may deliver both for one shortcut. */
export function run(id: string, source: "menu" | "key" | "ui" = "ui") {
  const now = performance.now();
  if (source !== "ui" && last.id === `${source === "menu" ? "key" : "menu"}:${id}` && now - last.at < 250) return;
  last.id = `${source}:${id}`;
  last.at = now;
  const s = get();
  switch (id) {
    case "new-request": return actions.newTab();
    case "new-project": return set({ dialog: { kind: "project" } });
    case "import": return set({ dialog: { kind: "project", importing: true } });
    case "settings": return set({ dialog: { kind: "settings" } });
    case "palette": return set({ dialog: s.dialog?.kind === "palette" ? null : { kind: "palette" } });
    case "check-updates": return void actions.checkUpdate(true);
    case "toggle-sidebar": return set({ sidebar: !s.sidebar });
    case "toggle-layout": return void actions.settings({ layout: s.settings.layout === "side" ? "stacked" : "side" });
    case "close-tab": return s.dialog ? set({ dialog: null }) : actions.closeTab(s.active);
  }
  // The rest act on the request, which a dialog is covering.
  if (s.dialog) return;
  switch (id) {
    case "save": return void actions.save();
    case "send": return void actions.send();
    case "copy-code": return void actions.copyCode();
    case "focus-url": return focusUrl();
  }
}
