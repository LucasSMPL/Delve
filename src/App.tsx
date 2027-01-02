import { listen } from "@tauri-apps/api/event";
import { CircleAlert, CircleCheck, Columns2, Copy, PanelLeft, Plus, Rows2, TriangleAlert, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Toaster } from "sonner";
import { Dialogs } from "./components/dialogs";
import { LangIcon } from "./components/LangIcon";
import { RequestPane } from "./components/RequestPane";
import { ResponsePane } from "./components/ResponsePane";
import { Method, Sidebar } from "./components/Sidebar";
import { Chevron, IconButton, Menu, Picker } from "./components/ui";
import { inApp } from "./lib/backend";
import { langOf, LANGS } from "./lib/code";
import { actions, activeTab, checkDaily, isDirty, run, tabName, toast, useStore, type Tab } from "./lib/store";
import { METHODS } from "./lib/types";
import { withUrl } from "./lib/url";

const KEYS: Record<string, string> = {
  "t": "new-request", "N": "new-project", "o": "import", "s": "save", "w": "close-tab", "Enter": "send", "C": "copy-code",
  "l": "focus-url", "k": "palette", "b": "toggle-sidebar", "\\": "toggle-layout", ",": "settings",
};

export function App() {
  const s = useStore();
  const tab = activeTab(s);

  useEffect(() => {
    void actions.start().catch((e) => (useStore.setState({ ready: true }), toast.error(String(e)))).then(checkDaily);
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === "Tab") {
        e.preventDefault();
        return actions.cycle(e.shiftKey ? -1 : 1);
      }
      if (!e.metaKey || e.ctrlKey || e.altKey) return;
      if (/^[1-9]$/.test(e.key)) {
        const { tabs } = useStore.getState();
        const t = e.key === "9" ? tabs[tabs.length - 1] : tabs[+e.key - 1];
        if (t) (e.preventDefault(), actions.select(t.key));
        return;
      }
      const id = KEYS[e.shiftKey ? e.key.toUpperCase() : e.key];
      if (id) (e.preventDefault(), e.stopPropagation(), run(id, "key"));
    };
    // Projects are plain files, so they may have changed while we were in the background.
    const focus = () => useStore.getState().ready && (checkDaily(), void actions.sync());
    const files = (e: DragEvent) => {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      if (e.type === "drop") useStore.setState({ dialog: { kind: "project", files: [...e.dataTransfer.files] } });
    };
    window.addEventListener("keydown", key, true);
    window.addEventListener("focus", focus);
    window.addEventListener("dragover", files);
    window.addEventListener("drop", files);
    const off = inApp ? listen<string>("menu", (e) => run(e.payload, "menu")) : null;
    const offFiles = inApp ? listen("projects-changed", focus) : null;
    return () => {
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("focus", focus);
      window.removeEventListener("dragover", files);
      window.removeEventListener("drop", files);
      void off?.then((f) => f());
      void offFiles?.then((f) => f());
    };
  }, []);

  if (!s.ready) return null;
  return (
    <div className="app">
      {s.sidebar && <Sidebar />}
      <main data-layout={s.settings.layout}>
        <div className={`tabstrip ${s.sidebar ? "" : "alone"}`} data-tauri-drag-region>
          {!s.sidebar && <IconButton label="Show Sidebar (⌘B)" onClick={() => run("toggle-sidebar")}><PanelLeft size={15} /></IconButton>}
          <div className="tabs" role="tablist" data-tauri-drag-region>
            {s.tabs.map((t) => <TabButton key={t.key} tab={t} active={t.key === s.active} />)}
            <IconButton label="New Request (⌘T)" onClick={() => run("new-request")}><Plus size={15} /></IconButton>
          </div>
          <IconButton label="Switch Layout (⌘\)" onClick={() => run("toggle-layout")}>{s.settings.layout === "side" ? <Columns2 size={15} /> : <Rows2 size={15} />}</IconButton>
        </div>
        {tab && <Workspace key={tab.key} tab={tab} />}
      </main>
      <Dialogs />
      <Toaster theme="dark" position="bottom-right" offset={16} gap={8} visibleToasts={3} icons={{
        success: <CircleCheck size={16} />, warning: <TriangleAlert size={16} />, error: <CircleAlert size={16} />,
      }} />
    </div>
  );
}

function TabButton({ tab, active }: { tab: Tab; active: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  const dirty = isDirty(tab);
  return (
    <div ref={ref} className={`tab ${active ? "active" : ""} ${dirty ? "dirty" : ""}`} onAuxClick={(e) => e.button === 1 && actions.closeTab(tab.key)}>
      <button role="tab" aria-selected={active} onClick={() => actions.select(tab.key)}><Method m={tab.draft.method} /><span className="name">{tabName(tab)}</span></button>
      <button className="x" aria-label={`Close ${tabName(tab)}${dirty ? ", unsaved changes" : ""}`} onClick={() => actions.closeTab(tab.key)}><i /><X size={12} /></button>
    </div>
  );
}

function CopyButton() {
  const lang = useStore((s) => langOf(s.settings.copyAs));
  const [at, setAt] = useState<{ x: number; y: number; end: true } | null>(null);
  const ref = useRef<HTMLDivElement>(null);
  const open = () => {
    const b = ref.current!.getBoundingClientRect();
    setAt({ x: b.right, y: b.bottom + 4, end: true });
  };
  return (
    <div className="copy" ref={ref}>
      <button className="btn outline" title={`Copy as ${lang.short} (⇧⌘C)`} aria-label={`Copy as ${lang.short}`} onClick={() => run("copy-code")}><Copy size={14} />{lang.short}</button>
      <button className="btn outline more" title="Copy as Another Language" aria-label="Copy as Another Language" aria-haspopup="menu" aria-expanded={!!at} onClick={open}><Chevron /></button>
      {at && <Menu at={at} onClose={() => setAt(null)} items={LANGS.map((l) => ({
        label: l.label, icon: <LangIcon lang={l.id} />, className: "lang-item", checked: l.id === lang.id, onClick: () => void actions.copyAs(l.id),
      }))} />}
    </div>
  );
}

function Workspace({ tab }: { tab: Tab }) {
  const split = useStore((s) => s.split);
  const layout = useStore((s) => s.settings.layout);
  const panes = useRef<HTMLDivElement>(null);
  const r = tab.draft;
  const resize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const box = panes.current!.getBoundingClientRect();
    const move = (m: PointerEvent) => {
      const at = layout === "side" ? (m.clientX - box.left) / box.width : (m.clientY - box.top) / box.height;
      useStore.setState({ split: Math.min(0.8, Math.max(0.2, at)) });
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("lostpointercapture", () => el.removeEventListener("pointermove", move), { once: true });
  };
  return (
    <div className="workspace">
      <div className="urlbar">
        <div className="url-field">
          <Picker label="Method" className={`method m-${r.method.toLowerCase()}`} value={r.method}
            options={[...new Set([...METHODS, r.method])].map((m) => ({ value: m, label: m, className: `method m-${m.toLowerCase()}` }))}
            onChange={(method) => actions.edit(tab.key, (x) => ({ ...x, method }))} />
          <input
            id="url" value={r.url} placeholder="Enter a URL or paste a cURL command" aria-label="URL" spellCheck={false} autoCapitalize="off" autoCorrect="off" autoFocus={!r.url}
            onChange={(e) => actions.edit(tab.key, (x) => withUrl(x, e.target.value))}
            onPaste={(e) => actions.pasteCurl(tab.key, e.clipboardData.getData("text")) && e.preventDefault()}
            onKeyDown={(e) => e.key === "Enter" && !e.metaKey && void actions.send(tab.key)}
          />
        </div>
        <CopyButton />
        <button className="btn solid" title="⌘↵" onClick={() => void actions.send(tab.key)}>Send</button>
      </div>
      <div className="panes" ref={panes} style={{ "--split": `${split * 100}%` } as React.CSSProperties}>
        <RequestPane tab={tab} />
        <div className="divider" onPointerDown={resize} onDoubleClick={() => useStore.setState({ split: 0.5 })} />
        <ResponsePane tab={tab} />
      </div>
    </div>
  );
}
