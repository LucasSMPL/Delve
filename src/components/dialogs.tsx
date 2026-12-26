import { ClipboardPaste, Columns2, Download, FileDown, FilePlus, FolderPlus, Globe, PanelLeft, Settings, Terminal, type LucideIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { backend, type AgentState } from "../lib/backend";
import { looksLikeCurl, parseCurl } from "../lib/curl";
import { ago } from "../lib/format";
import { count, importTexts, type Imported } from "../lib/import";
import { lookOf, nextLook, type Look } from "../lib/look";
import { actions, allFolders, allRequests, findNode, run, tabName, toast, useStore } from "../lib/store";
import { siteOf } from "../lib/site";
import { emptyReq } from "../lib/types";
import { withUrl } from "../lib/url";
import { AgentIcon, AgentStack, type Agent } from "./AgentIcon";
import { FORMATS } from "./FormatIcon";
import { LookPicker, ProjectIcon } from "./Look";
import { Method } from "./Sidebar";
import { Chevron, Menu, Modal } from "./ui";

const close = () => useStore.setState({ dialog: null });

export function Dialogs() {
  const d = useStore((s) => s.dialog);
  if (!d) return null;
  if (d.kind === "palette") return <Palette />;
  if (d.kind === "settings") return <SettingsDialog />;
  if (d.kind === "import") return <ImportDialog files={d.files} />;
  if (d.kind === "save") return <SaveDialog tabKey={d.key} thenClose={d.thenClose} />;
  if (d.kind === "conflict") return <ConflictDialog tabKey={d.key} thenClose={d.thenClose} />;
  if (d.kind === "project") return <ProjectDialog key={d.id} id={d.id} />;
  return <CloseDialog tabKey={d.key} />;
}

const COMMANDS: [string, string, string, LucideIcon][] = [
  ["new-request", "Create New Request", "⌘ T", FilePlus],
  ["new-project", "Create New Project", "⇧ ⌘ N", FolderPlus],
  ["import", "Import from Another App", "⌘ O", Download],
  ["copy-curl", "Copy as cURL", "⇧ ⌘ C", Terminal],
  ["toggle-layout", "Switch Layout", "⌘ \\", Columns2],
  ["toggle-sidebar", "Toggle Sidebar", "⌘ B", PanelLeft],
  ["settings", "Settings", "⌘ ,", Settings],
];

function Palette() {
  const [q, setQ] = useState("");
  const [at, setAt] = useState(0);
  const tree = useStore((s) => s.tree);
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
    const commands = COMMANDS.filter(([, l]) => hit(l)).map(([id, label, hint, icon]): Item => ({ key: id, label, hint, icon, run: () => run(id) }));
    const isUrl = /^(https?:\/\/|localhost\b|[\w-]+(\.[\w-]+)+([/:?]|$))\S*$/i.test(text);
    const url: Item[] = isUrl ? [{ key: "url", label: `Open ${text}`, hint: "New Request", icon: Globe, run: () => actions.newTab(withUrl(emptyReq(), text)) }] : [];
    return words.length ? [...url, ...requests, ...commands] : [...commands.slice(0, 3), ...requests, ...commands.slice(3)];
  }, [q, tree]);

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
  const toggle = (key: "followRedirects" | "verifyTls" | "siteIcons", label: string, note: string) => (
    <div className="setting">
      <div id={key}>{label}<p>{note}</p></div>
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

function ProjectDialog({ id }: { id?: string }) {
  const tree = useStore((s) => s.tree);
  const node = id ? findNode(tree, id) : undefined;
  const [name, setName] = useState(node?.name ?? "");
  const siteIcons = useStore((s) => s.settings.siteIcons);
  const [look, setLook] = useState<Look>(() => (node?.kind === "folder" ? lookOf(node) : nextLook(tree)));
  return (
    <Modal label={id ? "Edit Project" : "New Project"} className="project-dialog" onClose={close}>
      <form onSubmit={(e) => (e.preventDefault(), name.trim() && void actions.saveProject(id, name.trim(), look))}>
        <h2>{id ? "Edit Project" : "New Project"}</h2>
        <div className="name-field"><ProjectIcon look={look} size={17} /><input data-autofocus autoFocus value={name} placeholder="Name" aria-label="Name" spellCheck={false} onChange={(e) => setName(e.target.value)} /></div>
        <LookPicker look={look} onChange={setLook} pending={siteIcons && !(node?.kind === "folder" && node.site)} />
        <div className="buttons"><button type="button" className="btn ghost" onClick={close}>Cancel</button><button className="btn solid" disabled={!name.trim()}>{id ? "Save" : "Create"}</button></div>
      </form>
    </Modal>
  );
}

const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;

function ImportDialog({ files }: { files?: File[] }) {
  const [found, setFound] = useState<Imported | null>(null);
  const [error, setError] = useState("");
  const siteIcons = useStore((s) => s.settings.siteIcons);
  const [looks, setLooks] = useState<Look[]>([]);
  const [picking, setPicking] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const read = (texts: string[]) => {
    try {
      const r = importTexts(texts);
      if (!count(r.nodes).requests) throw new Error("There are no requests in that file.");
      const next: Look[] = [];
      for (const _ of r.nodes) next.push(nextLook(useStore.getState().tree, next));
      setLooks(next);
      setPicking(null);
      setFound(r);
      setError("");
    } catch (e) {
      setFound(null);
      setError(e instanceof Error ? e.message : "That file couldn't be read.");
    }
  };
  const readFiles = async (list: File[]) => {
    if (list.length) read(await Promise.all(list.map((f) => f.text())));
  };
  useEffect(() => void (files && readFiles(files)), [files]);
  useEffect(() => {
    if (!found || !siteIcons) return;
    let current = true;
    found.nodes.forEach((n, i) => {
      const site = siteOf(n);
      if (!site) return;
      const show = (favicon: string | null) => favicon && current && setLooks((all) => all.map((l, j) => (j === i ? { ...l, favicon } : l)));
      // Without one, the project just keeps its box.
      void backend.previewIcon(site).then(show, () => {});
    });
    return () => void (current = false);
  }, [found, siteIcons]);
  const c = found && count(found.nodes);
  return (
    <Modal label="Import" className="import" onClose={close}>
      <h2>Import</h2>
      {found && c ? (
        <>
          <div className="found">
            {found.nodes.map((n, i) => (
              <div key={i}>
                <button className="found-name" aria-expanded={picking === i} title="Change Icon and Color" onClick={() => setPicking(picking === i ? null : i)}><ProjectIcon look={looks[i]} size={17} /><strong>{n.name}</strong><span className="hint">Icon and Color</span></button>
                {picking === i && <LookPicker look={looks[i]} pending={siteIcons} onChange={(l) => setLooks(looks.map((x, j) => (j === i ? l : x)))} />}
              </div>
            ))}
            <p>{found.source}, {plural(c.requests, "request")}{c.folders > found.nodes.length ? ` in ${plural(c.folders - found.nodes.length, "folder")}` : ""}</p>
          </div>
          {found.notes.length > 0 && <ul className="notes">{found.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
          <div className="buttons">
            <button className="btn ghost" onClick={() => setFound(null)}>Back</button>
            <button className="btn solid" data-autofocus autoFocus disabled={busy} onClick={async () => (setBusy(true), await actions.importNodes(found.nodes.map((n, i) => (n.kind === "folder" ? { ...n, icon: looks[i].icon, color: looks[i].color } : n))), setBusy(false))}>Import {plural(c.requests, "Request")}</button>
          </div>
        </>
      ) : (
        <>
          <button className={`dropzone ${over ? "over" : ""}`} data-autofocus onClick={() => input.current?.click()} onDragOver={() => setOver(true)} onDragLeave={() => setOver(false)} onDrop={() => setOver(false)}>
            <span className="drop-icon"><FileDown size={20} /></span>
            <strong>{over ? "Drop to Import" : "Drop Files Here"}</strong>
            <span>{over ? "Delve will show you what it found first" : "or click to choose them"}</span>
            <span className="formats">
              {FORMATS.map((f) => <span key={f.name}><svg width="14" height="14" viewBox="0 0 24 24" fill={f.color} aria-hidden><path d={f.path} /></svg>{f.name}</span>)}
              <span>HAR</span>
            </span>
          </button>
          <input ref={input} type="file" multiple hidden onChange={(e) => (void readFiles([...(e.target.files ?? [])]), (e.target.value = ""))} />
          <div className="paste">
            <ClipboardPaste size={16} />
            <textarea rows={1} placeholder="Or paste a file's contents or a cURL command" aria-label="Paste to Import" spellCheck={false} value=""
            onChange={() => {}} onPaste={(e) => (e.preventDefault(), read([e.clipboardData.getData("text")]))} />
          </div>
          {error && <p className="bad" role="alert">{error}</p>}
          <p className="note">Variables like {"{{base_url}}"} become their real values. To use a Postman environment, choose its file together with the collection.</p>
        </>
      )}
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
