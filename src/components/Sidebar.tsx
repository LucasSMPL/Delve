import { ArrowLeft, ChevronRight, History, PanelLeft, Plus, Search, Settings } from "lucide-react";
import { useRef, useState } from "react";
import { backend } from "../lib/backend";
import { actions, parentOf, run, useStore } from "../lib/store";
import { lookOf } from "../lib/look";
import type { TreeNode } from "../lib/types";
import { ProjectIcon } from "./Look";
import { tone } from "./ResponsePane";
import { IconButton, Menu, type MenuItem } from "./ui";

export const Method = ({ m }: { m: string }) => <span className={`method m-${m.toLowerCase()}`}>{m === "DELETE" ? "DEL" : m === "OPTIONS" ? "OPT" : m.slice(0, 5)}</span>;

type Drop = { id: string; where: "before" | "after" | "inside" };

export function Sidebar() {
  const side = useStore((s) => s.side);
  return (
    <aside className="sidebar">
      <div className="titlebar" data-tauri-drag-region>
        <IconButton label="Hide Sidebar (⌘B)" onClick={() => run("toggle-sidebar")}><PanelLeft size={15} /></IconButton>
      </div>
      <button className="find" onClick={() => run("palette")}><Search size={14} /><span>Search or Run</span><kbd>⌘ K</kbd></button>
      {side === "projects" ? <Projects /> : <HistoryList />}
      <footer>
        {side === "projects"
          ? <button className="foot" onClick={() => useStore.setState({ side: "history" })}><History size={15} />History</button>
          : <button className="foot" onClick={() => useStore.setState({ side: "projects" })}><ArrowLeft size={15} />Projects</button>}
        <IconButton label="Settings (⌘,)" onClick={() => run("settings")}><Settings size={15} /></IconButton>
      </footer>
    </aside>
  );
}

function Projects() {
  const tree = useStore((s) => s.tree);
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const [drop, setDrop] = useState<Drop | null>(null);
  const dragging = useRef<{ id: string; folder: boolean } | null>(null);

  const add = (e: React.MouseEvent<HTMLElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    setMenu({ x: b.left, y: b.bottom + 4, items: [{ label: "New Project…", onClick: () => run("new-project") }, { label: "Import…", onClick: () => run("import") }] });
  };
  const context = (n: TreeNode, x: number, y: number) =>
    setMenu({
      x, y,
      items: [
        ...(n.kind === "folder"
          ? [{ label: "New Request", onClick: () => void actions.newRequestIn(n.id) }, { label: "New Folder", onClick: () => void actions.newFolder(n.id) }, "-" as const]
          : [{ label: "Copy as cURL", onClick: () => void actions.copyCurl(n.request) }, { label: "Duplicate", onClick: () => void actions.duplicate(n.id) }, "-" as const]),
        { label: "Rename", onClick: () => useStore.setState({ renaming: n.id }) },
        ...(n.kind === "folder" && !parentOf(n.id) ? [{ label: "Icon and Color…", onClick: () => useStore.setState({ dialog: { kind: "project" as const, id: n.id } }) }] : []),
        { label: "Show in Finder", onClick: () => void backend.reveal(n.id) },
        "-",
        { label: "Move to Trash", className: "bad", onClick: () => void actions.remove(n.id) },
      ],
    });

  /** Where a drop on `n` would land, or null when it isn't allowed. */
  const target = (e: React.DragEvent, n: TreeNode): Drop | null => {
    const d = dragging.current;
    if (!d || d.id === n.id || n.id.startsWith(`${d.id}/`)) return null;
    const b = e.currentTarget.getBoundingClientRect();
    const y = (e.clientY - b.top) / b.height;
    const where = n.kind === "folder" ? (y < 0.25 ? "before" : y > 0.75 ? "after" : "inside") : y < 0.5 ? "before" : "after";
    // Only projects live at the top level.
    if (where !== "inside" && !parentOf(n.id) && !d.folder) return { id: n.id, where: "inside" };
    return { id: n.id, where };
  };
  const finish = (siblings: TreeNode[]) => {
    const d = dragging.current;
    if (d && drop) {
      if (drop.where === "inside") void actions.move(d.id, drop.id, null);
      else {
        const i = siblings.findIndex((s) => s.id === drop.id);
        const before = drop.where === "before" ? drop.id : (siblings.slice(i + 1).find((s) => s.id !== d.id)?.id ?? null);
        void actions.move(d.id, parentOf(drop.id), before);
      }
    }
    dragging.current = null;
    setDrop(null);
  };

  const render = (nodes: TreeNode[], depth: number): React.ReactNode =>
    nodes.map((n) => (
      <Item
        key={n.id} node={n} depth={depth} drop={drop?.id === n.id ? drop.where : null} onMenu={context}
        drag={{
          draggable: true,
          onDragStart: (e) => {
            dragging.current = { id: n.id, folder: n.kind === "folder" };
            e.dataTransfer.effectAllowed = "move";
            e.dataTransfer.setData("text/plain", n.name);
          },
          onDragOver: (e) => {
            const t = target(e, n);
            if (t) e.preventDefault();
            if (t?.id !== drop?.id || t?.where !== drop?.where) setDrop(t);
          },
          onDrop: (e) => (e.preventDefault(), e.stopPropagation(), finish(nodes)),
          onDragEnd: () => ((dragging.current = null), setDrop(null)),
        }}
      >
        {n.kind === "folder" && (n.children.length ? render(n.children, depth + 1) : <div className="none" style={{ paddingLeft: 28 + depth * 14 }}>Empty</div>)}
      </Item>
    ));

  return (
    <>
      <div className="side-head"><span>Projects</span><IconButton label="Add a Project" onClick={add}><Plus size={15} /></IconButton></div>
      <div className="tree">
        {tree.length ? render(tree, 0) : (
          <div className="start">
            <p>Projects keep your requests in folders on this Mac.</p>
            <button className="btn outline" onClick={() => run("new-project")}>New Project</button>
            <button className="btn outline" onClick={() => run("import")}>Import</button>
          </div>
        )}
      </div>
      {menu && <Menu at={menu} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  );
}

function Item({ node: n, depth, children, drop, drag, onMenu }: {
  node: TreeNode; depth: number; children: React.ReactNode; drop: Drop["where"] | null;
  drag: Pick<React.HTMLAttributes<HTMLElement>, "draggable" | "onDragStart" | "onDragOver" | "onDrop" | "onDragEnd">;
  onMenu: (n: TreeNode, x: number, y: number) => void;
}) {
  const open = useStore((s) => !!s.open[n.id]);
  const renaming = useStore((s) => s.renaming === n.id);
  const active = useStore((s) => s.tabs.find((t) => t.key === s.active)?.id === n.id);
  const pad = { paddingLeft: (n.kind === "folder" ? 8 : 13) + depth * 14 };
  const chevron = <ChevronRight size={12} strokeWidth={2.2} className={open ? "chev open" : "chev"} />;
  const project = n.kind === "folder" && depth === 0;
  const inner = (
    <>
      {n.kind === "request" ? <Method m={n.request.method} /> : project ? <ProjectIcon look={lookOf(n)} /> : chevron}
      {renaming ? (
        <input
          autoFocus defaultValue={n.name} aria-label="Name" spellCheck={false}
          onFocus={(e) => e.target.select()}
          onKeyDown={(e) => {
            if (e.key === "Enter") e.currentTarget.blur();
            if (e.key === "Escape") {
              e.currentTarget.value = n.name;
              e.currentTarget.blur();
            }
          }}
          onBlur={(e) => void actions.rename(n.id, e.target.value)}
        />
      ) : <span className="name">{n.name}</span>}
      {project && !renaming && chevron}
    </>
  );
  const cls = `item ${depth === 0 ? "project" : ""} ${active ? "active" : ""} ${drop ? `drop-${drop}` : ""}`;
  return (
    <>
      {renaming ? <div className={cls} style={pad}>{inner}</div> : (
        <button
          className={cls} style={pad} title={n.kind === "request" ? n.request.url : undefined} aria-expanded={n.kind === "folder" ? open : undefined} {...drag}
          onClick={() => (n.kind === "folder" ? actions.toggle(n.id) : actions.openRequest(n.id))}
          onDoubleClick={() => n.kind === "request" && useStore.setState({ renaming: n.id })}
          onContextMenu={(e) => (e.preventDefault(), onMenu(n, e.clientX, e.clientY))}
          onKeyDown={(e) => {
            if (e.key === "F2") useStore.setState({ renaming: n.id });
            if (n.kind === "folder" && ((e.key === "ArrowRight" && !open) || (e.key === "ArrowLeft" && open))) actions.toggle(n.id);
          }}
        >
          {inner}
        </button>
      )}
      {open && children}
    </>
  );
}

const when = (at: number) => {
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return d.toDateString() === new Date().toDateString() ? time : `${d.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
};

function HistoryList() {
  const history = useStore((s) => s.history);
  return (
    <>
      <div className="side-head"><span>History</span>{history.length > 0 && <button className="text-btn" onClick={actions.clearHistory}>Clear</button>}</div>
      <div className="tree">
        {!history.length && <div className="start"><p>Requests you send show up here.</p></div>}
        {history.map((h) => (
          <button key={h.at} className="item past" title={h.req.url} onClick={() => actions.newTab(h.req, h.name)}>
            <Method m={h.req.method} />
            <span className="name">{h.name}<small>{when(h.at)}</small></span>
            <span className={`code ${tone(h.status)}`}>{h.status ?? "Failed"}</span>
          </button>
        ))}
      </div>
    </>
  );
}
