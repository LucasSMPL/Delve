import { ClipboardPaste, KeyRound, LoaderCircle, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { backend } from "../lib/backend";
import { count, importTexts, type Imported } from "../lib/import";
import { groupByPath } from "../lib/import/group";
import { importLink, looksLikeLink, NeedsToken } from "../lib/import/link";
import { nextLook, type Look } from "../lib/look";
import { siteOf } from "../lib/site";
import { actions, useStore } from "../lib/store";
import type { NewNode } from "../lib/types";
import { FORMATS } from "./FormatIcon";
import { LookPicker, ProjectIcon } from "./Look";
import { Chevron, IconButton, Modal } from "./ui";

const plural = (n: number, w: string) => `${n.toLocaleString()} ${w}${n === 1 ? "" : "s"}`;
const close = () => useStore.setState({ dialog: null });

/** "Alerts, Aviation, Stations and 8 more" */
function some(names: string[]) {
  const rest = names.length > 4 ? [`${names.length - 3} more`] : names.slice(3);
  const all = [...names.slice(0, 3), ...rest];
  return all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}` : all[0];
}

/** Starts empty, or from a link, files or pasted text. `importing` puts the cursor there. */
export function NewProject({ files, importing }: { files?: File[]; importing?: boolean }) {
  const siteIcons = useStore((s) => s.settings.siteIcons);
  const [name, setName] = useState("");
  // Once you've typed a name, an import doesn't replace it.
  const [named, setNamed] = useState(false);
  // One per project. There are only several when a file holds several.
  const [looks, setLooks] = useState<Look[]>(() => [nextLook(useStore.getState().tree)]);
  const [picking, setPicking] = useState<number | null>(null);
  const [found, setFound] = useState<Imported | null>(null);
  const [byPath, setByPath] = useState(true);
  const [typed, setTyped] = useState("");
  const [token, setToken] = useState("");
  const [locked, setLocked] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState("");
  const load = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const submit = useRef<HTMLButtonElement>(null);

  const type = (text: string) => (load.current++, setTyped(text), setLoading(false), setLocked(false), setToken(""), setError(""));
  const read = (parse: () => Imported) => {
    try {
      const r = parse();
      if (!count(r.nodes).requests) throw new Error("There are no requests in that file.");
      const next = [{ ...looks[0], favicon: undefined }];
      while (next.length < r.nodes.length) next.push({ ...nextLook(useStore.getState().tree, next), favicon: undefined });
      type("");
      setLooks(next);
      setPicking(null);
      setByPath(true);
      if (!named) setName(r.nodes[0].name);
      setFound(r);
    } catch (e) {
      setFound(null);
      setError(e instanceof Error ? e.message : "That file couldn't be read.");
    }
  };
  const readLink = async (link: string) => {
    const id = ++load.current;
    setLoading(true);
    setError("");
    try {
      const r = await importLink(link, token, useStore.getState().settings.verifyTls);
      if (id === load.current) read(() => r);
    } catch (e) {
      if (id !== load.current) return;
      setLocked(e instanceof NeedsToken);
      setError((e as Error).message);
      if (!(e instanceof NeedsToken)) field.current?.select();
    }
    if (id === load.current) setLoading(false);
  };
  const readText = (text: string) => {
    if (!text.trim()) return;
    const link = looksLikeLink(text);
    type(link ? text.trim() : "");
    if (link) void readLink(text);
    else read(() => importTexts([text]));
  };
  const readFiles = async (list: File[]) => {
    if (!list.length) return;
    type("");
    const texts = await Promise.all(list.map((f) => f.text()));
    read(() => importTexts(texts));
  };
  const remove = () => {
    setFound(null);
    setPicking(null);
    if (!named) setName("");
    setLooks([{ ...looks[0], favicon: undefined }]);
  };

  useEffect(() => void (files && readFiles(files)), [files]);
  useEffect(() => {
    // Whatever had the focus may be gone now.
    if (!document.activeElement || document.activeElement === document.body) (found ? submit : field).current?.focus();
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
  useEffect(() => {
    // Files can be dropped anywhere in the window. App opens them.
    const drag = (e: DragEvent) => setOver(e.type === "dragover" ? !!e.dataTransfer?.types.includes("Files") : e.type === "dragleave" && !!e.relatedTarget);
    const events = ["dragover", "dragleave", "drop"] as const;
    events.forEach((e) => window.addEventListener(e, drag));
    return () => events.forEach((e) => window.removeEventListener(e, drag));
  }, []);

  const grouped = useMemo(() => found && groupByPath(found.nodes), [found]);
  const nodes = (byPath && grouped) || found?.nodes || [];
  const c = found && count(nodes);
  const several = nodes.length > 1;
  const folders = (grouped ?? []).flatMap((g, i) => (g !== found!.nodes[i] && g.kind === "folder" ? g.children.filter((n) => n.kind === "folder").map((n) => n.name) : []));
  // There's something in the field that hasn't been opened yet.
  const waiting = !found && !!typed.trim();
  const ready = !busy && !loading && (waiting ? !locked || !!token.trim() : several || !!name.trim());

  const go = async () => {
    if (!ready) return;
    if (waiting) return locked ? readLink(typed) : readText(typed);
    setBusy(true);
    if (found) await actions.importNodes(nodes.map((n, i): NewNode => (n.kind === "folder" ? { ...n, name: several ? n.name : name.trim(), icon: looks[i].icon, color: looks[i].color } : n)));
    else await actions.saveProject(undefined, name.trim(), looks[0]);
    setBusy(false);
  };
  const picker = (i: number) => picking === i && <LookPicker look={looks[i]} pending={siteIcons} onChange={(l) => setLooks(looks.map((x, j) => (j === i ? l : x)))} />;
  const pick = (i: number) => ({ type: "button" as const, title: "Change Icon and Color", "aria-expanded": picking === i, onClick: () => setPicking(picking === i ? null : i) });

  return (
    <Modal label="New Project" className="new-project" onClose={close}>
      <form onSubmit={(e) => (e.preventDefault(), void go())}>
        <h2>New Project</h2>
        {several ? (
          <div className="found">
            {nodes.map((n, i) => (
              <div key={i}>
                <button className="found-name" {...pick(i)}><ProjectIcon look={looks[i]} size={17} /><strong>{n.name}</strong><span className="hint">Icon and Color</span></button>
                {picker(i)}
              </div>
            ))}
          </div>
        ) : (
          <>
            <div className="name-field">
              <button className="pick" aria-label="Change Icon and Color" {...pick(0)}><ProjectIcon look={looks[0]} size={17} /><Chevron /></button>
              <input autoFocus={!importing} value={name} placeholder="Name" aria-label="Name" spellCheck={false} onChange={(e) => (setName(e.target.value), setNamed(!!e.target.value.trim()))} />
            </div>
            {picker(0)}
          </>
        )}

        {found && c ? (
          <div className="source">
            <div>
              <strong>{found.source}</strong>
              <span>{plural(c.requests, "request")}{c.folders > nodes.length ? ` in ${plural(c.folders - nodes.length, "folder")}` : ""}</span>
              <IconButton label="Remove" onClick={remove}><X size={14} /></IconButton>
            </div>
            {grouped && (
              <button type="button" className="by-path" role="switch" aria-checked={byPath} onClick={() => setByPath(!byPath)}>
                <span><strong>Group into Folders</strong><span>{byPath ? some(folders) : "Requests stay in one long list"}</span></span>
                <span className="switch"><i /></span>
              </button>
            )}
          </div>
        ) : (
          <>
            <h3>Import <span>Optional</span></h3>
            <div className={`paste ${over ? "over" : ""}`}>
              {loading ? <LoaderCircle size={16} className="spin" /> : <ClipboardPaste size={16} />}
              <textarea ref={field} rows={1} autoFocus={importing} placeholder={over ? "Drop to import" : "Paste an OpenAPI link or cURL command"} aria-label="Import From" spellCheck={false} value={typed}
                onChange={(e) => type(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), readText(typed))}
                onPaste={(e) => {
                  e.preventDefault();
                  const { selectionStart, selectionEnd } = e.currentTarget;
                  readText(typed.slice(0, selectionStart) + e.clipboardData.getData("text") + typed.slice(selectionEnd));
                }} />
              <button type="button" className="btn outline" title="JSON, YAML or HAR" onClick={() => input.current?.click()}>Choose File</button>
            </div>
            <input ref={input} type="file" multiple hidden onChange={(e) => (void readFiles([...(e.target.files ?? [])]), (e.target.value = ""))} />
            {locked && (
              <>
                <div className="paste">
                  <KeyRound size={16} />
                  <input type="password" autoFocus autoComplete="off" placeholder="Token, or a header like X-API-Key: abc" aria-label="Token" value={token} onChange={(e) => setToken(e.target.value)} />
                </div>
                <p className="note">This link needs a token. It's only used to download the spec and isn't saved.</p>
              </>
            )}
            {error && <p className="bad" role="alert">{error}</p>}
            {!locked && !error && (
              <div className="formats">
                {FORMATS.map((f) => <span key={f.name}><svg width="14" height="14" viewBox="0 0 24 24" fill={f.color} aria-hidden><path d={f.path} /></svg>{f.name}</span>)}
                <span>HAR</span>
              </div>
            )}
          </>
        )}
        {found && found.notes.length > 0 && <ul className="notes">{found.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        <div className="buttons">
          <button type="button" className="btn ghost" onClick={close}>Cancel</button>
          <button ref={submit} className="btn solid" disabled={!ready}>{c ? `Import ${plural(c.requests, "Request")}` : waiting ? "Continue" : "Create"}</button>
        </div>
      </form>
    </Modal>
  );
}
