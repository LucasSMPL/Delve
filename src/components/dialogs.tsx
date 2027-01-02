import { Columns2, Download, FilePlus, FolderPlus, Globe, PanelLeft, RefreshCw, Settings, Terminal, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { backend, type AgentState } from "../lib/backend";
import { langOf } from "../lib/code";
import { looksLikeCurl, parseCurl } from "../lib/curl";
import { ago, shortVersion } from "../lib/format";
import { lookOf, nextLook, type Look } from "../lib/look";
import { actions, allFolders, allRequests, findNode, run, tabName, toast, useStore } from "../lib/store";
import { emptyReq } from "../lib/types";
import { withUrl } from "../lib/url";
import { AgentIcon, AgentStack, type Agent } from "./AgentIcon";
import { LookPicker, ProjectIcon } from "./Look";
import { NewProject } from "./NewProject";
import { Method } from "./Sidebar";
import { Chevron, Menu, Modal } from "./ui";

const close = () => useStore.setState({ dialog: null });

export function Dialogs() {
  const d = useStore((s) => s.dialog);
  if (!d) return null;
  if (d.kind === "palette") return <Palette />;
  if (d.kind === "settings") return <SettingsDialog />;
  if (d.kind === "save") return <SaveDialog tabKey={d.key} thenClose={d.thenClose} />;
  if (d.kind === "conflict") return <ConflictDialog tabKey={d.key} thenClose={d.thenClose} />;
  if (d.kind === "project") return d.id ? <EditProject key={d.id} id={d.id} /> : <NewProject files={d.files} importing={d.importing} />;
  return <CloseDialog tabKey={d.key} />;
}

const COMMANDS: [string, string, string, LucideIcon][] = [
  ["new-request", "Create New Request", "⌘ T", FilePlus],
  ["new-project", "Create New Project", "⇧ ⌘ N", FolderPlus],
  ["import", "Import a Link or File", "⌘ O", Download],
  ["copy-code", "Copy as Code", "⇧ ⌘ C", Terminal],
  ["toggle-layout", "Switch Layout", "⌘ \\", Columns2],
  ["toggle-sidebar", "Toggle Sidebar", "⌘ B", PanelLeft],
  ["settings", "Settings", "⌘ ,", Settings],
  ["check-updates", "Check for Updates", "", RefreshCw],
];

function Palette() {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const tree = useStore((s) => s.tree);
  const lang = useStore((s) => langOf(s.settings.copyAs).short);
  const listRef = useRef<HTMLDivElement>(null);
  const items = useMemo(() => {
    type Item = { key: string; label: string; hint: string; method?: string; icon?: LucideIcon; run: () => void };
    const text = q.trim();
    if (looksLikeCurl(text)) {
      return [{ key: "curl", label: "Open This cURL Command", hint: "New Request", icon: Terminal, run: () => {
        try {
          actions.newTab(parseCurl(text));
        } catch (e) {
          toast.error((e as Error).message);
        }
      } }] as Item[];
    }
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const hit = (s: string) => words.every((w) => s.toLowerCase().includes(w));
    const requests = allRequests(tree).filter(({ node, path }) => hit(`${node.request.method} ${path.join(" ")} ${node.name} ${node.request.url}`)).slice(0, words.length ? 40 : 6)
      .map(({ node, path }): Item => ({ key: node.id, label: node.name, hint: path.join(" / "), method: node.request.method, run: () => (actions.reveal(node.id), actions.openRequest(node.id)) }));
    const commands = COMMANDS.map(([id, label, ...rest]) => [id, id === "copy-code" ? `Copy as ${lang}` : label, ...rest] as const).filter(([, l]) => hit(l)).map(([id, label, hint, icon]): Item => ({ key: id, label, hint, icon, run: () => run(id) }));
    const isUrl = /^(https?:\/\/|localhost\b|[\w-]+(\.[\w-]+)+([/:?]|$))\S*$/i.test(text);
    const url: Item[] = isUrl ? [{ key: "url", label: `Open ${text}`, hint: "New Request", icon: Globe, run: () => actions.newTab(withUrl(emptyReq(), text)) }] : [];
    return words.length ? [...url, ...requests, ...commands] : [...commands.slice(0, 3), ...requests, ...commands.slice(3)];
  }, [q, tree, lang]);

  const go = (i: number) => {
    const it = items[i];
    if (!it) return;
    close();
    it.run();
  };
  useEffect(() => void listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" }), [at]);
  return (
    <Modal label="Search or Run" className="palette" onClose={close}>
      <input
        data-autofocus autoFocus value={q} spellCheck={false} autoCapitalize="off" autoCorrect="off" placeholder="Search requests, or paste a URL or cURL command"
        role="combobox" aria-expanded aria-controls="palette-list"
        onChange={(e) => (setQ(e.target.value), setAt(0))}
        // Inputs flatten line breaks, which would glue a multi-line cURL command together.
        onPaste={(e) => {
          const t = e.clipboardData.getData("text");
          if (looksLikeCurl(t)) (e.preventDefault(), setQ(t.replace(/\\\r?\n/g, " ")), setAt(0));
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            if (items.length) setAt((at + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length);
          }
          if (e.key === "Enter") (e.preventDefault(), go(at));
        }}
      />
      <div className="palette-list" id="palette-list" role="listbox" ref={listRef}>
        {items.map((it, i) => (
          <button key={it.key} role="option" tabIndex={-1} aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => go(i)}>
            {it.method && <Method m={it.method} />}{it.icon && <it.icon size={16} />}<span className="name">{it.label}</span><span className="hint">{it.hint}</span>
          </button>
        ))}
        {!items.length && <p className="none">No requests match.</p>}
      </div>
    </Modal>
  );
}

const AGENTS: { agent: Agent; label: string; hint: string; is: (name: string) => boolean }[] = [
  { agent: "claude", label: "Claude Code", hint: "Copy Command", is: (n) => n.startsWith("claude-code") },
  { agent: "codex", label: "Codex", hint: "Copy Command", is: (n) => n.startsWith("codex") },
  { agent: "cursor", label: "Cursor", hint: "Open Cursor", is: (n) => n.startsWith("cursor") },
];

function ConnectAgent() {
  const [menu, setMenu] = useState<{ x: number; y: number; end: boolean } | null>(null);
  const [seen, setSeen] = useState<AgentState[]>([]);
  useEffect(() => {
    const look = () => void backend.agents().then(setSeen, () => {});
    look();
    const timer = setInterval(look, 2000);
    return () => clearInterval(timer);
  }, []);
  const known = (a: AgentState) => AGENTS.find((k) => k.is(a.name)) ?? { agent: "other" as const, label: a.name };
  const live = [...new Map(seen.filter((a) => a.connected).map((a) => [known(a).label, known(a)])).values()];
  const last = seen[0];
  const hint = (k: (typeof AGENTS)[number]) => (seen.some((a) => a.connected && k.is(a.name)) ? <span className="live">Connected</span> : k.hint);
  return (
    <div className="setting">
      <div>
        Connect an Agent
        <p>Lets agents add and edit your requests over MCP. They can't see auth values or sensitive headers, but they can see request bodies.</p>
        {last && (
          <div className="agent-status" role="status">
            {(live.length ? live : [known(last)]).map((k) => <span key={k.label}><AgentIcon agent={k.agent} />{k.label}</span>)}
            {live.length ? <small className="live">Connected</small> : <small>Last connected {ago(last.seen)}</small>}
          </div>
        )}
      </div>
      <button className="btn outline connect" aria-haspopup="menu" onClick={(e) => {
        const b = e.currentTarget.getBoundingClientRect();
        setMenu({ x: b.right, y: b.bottom + 4, end: true });
      }}><AgentStack />Connect<Chevron /></button>
      {menu && <Menu at={menu} onClose={() => setMenu(null)} items={[
        ...AGENTS.map((k) => ({ label: k.label, hint: hint(k), icon: <AgentIcon agent={k.agent} />, className: "tall", onClick: () => void actions.connect(k.agent) })),
        { label: "Other Agents", hint: "Copy Config", icon: <AgentIcon agent="other" />, className: "tall", onClick: () => void actions.connect("other") },
      ]} />}
    </div>
  );
}

function SettingsDialog() {
  const s = useStore((x) => x.settings);
  const [version, setVersion] = useState("");
  useEffect(() => void backend.version().then(setVersion, () => {}), []);
  const toggle = (key: "followRedirects" | "verifyTls" | "siteIcons" | "checkUpdates", label: string, note: string, extra?: ReactNode) => (
    <div className="setting">
      <div id={key}>{label}<p>{note}</p></div>
      {extra}
      <button role="switch" aria-checked={s[key]} aria-labelledby={key} className="switch" onClick={() => void actions.settings({ [key]: !s[key] })}><i /></button>
    </div>
  );
  return (
    <Modal label="Settings" className="settings" onClose={close}>
      <h2>Settings</h2>
      <div className="layouts" role="radiogroup" aria-label="Layout">
        {([["side", "Side by Side"], ["stacked", "Stacked"]] as const).map(([id, label]) => (
          <button key={id} role="radio" aria-checked={s.layout === id} onClick={() => void actions.settings({ layout: id })}>
            <span className={`preview ${id}`}><i /><b><u /><s><em /><em /></s></b></span>
            <span className="radio" />{label}
          </button>
        ))}
      </div>
      {toggle("followRedirects", "Follow Redirects", "Show the final response instead of the 3xx.")}
      {toggle("verifyTls", "Verify TLS Certificates", "Turn off to call local servers with self-signed certificates.")}
      {toggle("siteIcons", "Use Website Icons", "Get each project's icon from its API's website.")}
      {toggle("checkUpdates", "Check for Updates", `Ask GitHub once a day.${version && ` You have Delve ${shortVersion(version)}.`}`, (
        <button className="btn outline push" onClick={() => void actions.checkUpdate(true)}>Check Now</button>
      ))}
      <div className="setting">
        <div>Projects Folder<p className="mono">{s.projectsDir.replace(/^\/Users\/[^/]+/, "~")}</p></div>
        <button className="btn outline" onClick={async () => {
          const projectsDir = await backend.pickFolder();
          if (projectsDir) void actions.settings({ projectsDir });
        }}>Change</button>
      </div>
      <ConnectAgent />
    </Modal>
  );
}

function EditProject({ id }: { id: string }) {
  const tree = useStore((s) => s.tree);
  const node = findNode(tree, id);
  const [name, setName] = useState(node?.name ?? "");
  const siteIcons = useStore((s) => s.settings.siteIcons);
  const [look, setLook] = useState<Look>(() => (node?.kind === "folder" ? lookOf(node) : nextLook(tree)));
  return (
    <Modal label="Edit Project" className="project-dialog" onClose={close}>
      <form onSubmit={(e) => (e.preventDefault(), name.trim() && void actions.saveProject(id, name.trim(), look))}>
        <h2>Edit Project</h2>
        <div className="name-field"><ProjectIcon look={look} size={17} /><input data-autofocus autoFocus value={name} placeholder="Name" aria-label="Name" spellCheck={false} onChange={(e) => setName(e.target.value)} /></div>
        <LookPicker look={look} onChange={setLook} pending={siteIcons && !(node?.kind === "folder" && node.site)} />
        <div className="buttons"><button type="button" className="btn ghost" onClick={close}>Cancel</button><button className="btn solid" disabled={!name.trim()}>Save</button></div>
      </form>
    </Modal>
  );
}

function SaveDialog({ tabKey, thenClose }: { tabKey: string; thenClose?: boolean }) {
  const tab = useStore((s) => s.tabs.find((t) => t.key === tabKey));
  const tree = useStore((s) => s.tree);
  const folders = allFolders(tree);
  const [name, setName] = useState(tab ? tabName(tab) : "");
  const [parent, setParent] = useState(folders[0]?.id ?? "");
  const [project, setProject] = useState("My Project");
  if (!tab) return null;
  const ok = name.trim() && (parent || project.trim());
  return (
    <Modal label="Save Request" className="small" onClose={close}>
      <form onSubmit={(e) => (e.preventDefault(), ok && void actions.saveAs(tabKey, name.trim(), parent || null, project.trim(), thenClose))}>
        <h2>Save Request</h2>
        <label className="field"><span>Name</span><input data-autofocus autoFocus value={name} onFocus={(e) => e.target.select()} onChange={(e) => setName(e.target.value)} /></label>
        <label className="field"><span>Save In</span>
          <select value={parent} onChange={(e) => setParent(e.target.value)}>
            {folders.map((f) => <option key={f.id} value={f.id}>{"\u00a0\u00a0\u00a0".repeat(f.depth) + f.name}</option>)}
            <option value="">New Project</option>
          </select>
        </label>
        {!parent && <label className="field"><span>Project Name</span><input value={project} onChange={(e) => setProject(e.target.value)} /></label>}
        <div className="buttons"><button type="button" className="btn ghost" onClick={close}>Cancel</button><button className="btn solid" disabled={!ok}>Save</button></div>
      </form>
    </Modal>
  );
}

function ConflictDialog({ tabKey, thenClose }: { tabKey: string; thenClose?: boolean }) {
  const tab = useStore((s) => s.tabs.find((t) => t.key === tabKey));
  if (!tab) return null;
  return (
    <Modal label="Request Changed" className="conflict" onClose={close}>
      <h2>"{tabName(tab)}" Was Changed Somewhere Else</h2>
      <p>An agent or another app edited this request after you started. Only one version can be kept.</p>
      <div className="buttons">
        <button className="btn ghost" onClick={close}>Cancel</button>
        <span className="grow" />
        <button className="btn outline" onClick={() => actions.useFile(tabKey, thenClose)}>Use Their Version</button>
        <button className="btn solid" data-autofocus autoFocus onClick={() => (close(), void actions.save(tabKey, thenClose, true))}>Keep Mine</button>
      </div>
    </Modal>
  );
}

function CloseDialog({ tabKey }: { tabKey: string }) {
  const tab = useStore((s) => s.tabs.find((t) => t.key === tabKey));
  if (!tab) return null;
  return (
    <Modal label="Save Changes" className="small" onClose={close}>
      <h2>Save Changes to "{tabName(tab)}"?</h2>
      <div className="buttons">
        <button className="btn ghost" onClick={() => (close(), actions.closeTab(tabKey, true))}>Don't Save</button>
        <span className="grow" />
        <button className="btn outline" onClick={close}>Cancel</button>
        <button className="btn solid" data-autofocus autoFocus onClick={() => (close(), void actions.save(tabKey, true))}>Save</button>
      </div>
    </Modal>
  );
}
