import { Copy, Download, Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Res } from "../lib/backend";
import { bytes, formatJson, ms } from "../lib/format";
import { actions, type Tab } from "../lib/store";
import { Editor, type EditorHandle, type Lang } from "./Editor";
import { IconButton, Tabs } from "./ui";

export const tone = (s: number | null) => (s === null || s >= 500 ? "danger" : s >= 400 ? "warn" : s >= 300 ? "info" : "ok");

const header = (r: Res, name: string) => r.headers.find(([k]) => k === name)?.[1] ?? "";

function view(r: Res): { text: string; pretty: string | null; lang: Lang } {
  const text = r.text ?? "";
  const mime = header(r, "content-type").toLowerCase();
  // Some APIs send JSON as text/plain.
  const pretty = !r.truncated && (/json/.test(mime) || /^\s*[[{]/.test(text)) ? formatJson(text) : null;
  const lang: Lang = pretty !== null || /json/.test(mime) ? "json" : /html/.test(mime) ? "html" : /xml|svg/.test(mime) ? "xml" : "text";
  return { text, pretty, lang };
}

function fileName(r: Res) {
  const mime = header(r, "content-type").split(";")[0].trim();
  const last = new URL(r.url).pathname.split("/").filter(Boolean).pop() ?? "response";
  if (/\.\w{1,5}$/.test(last)) return last;
  const ext = /json/.test(mime) ? "json" : /html/.test(mime) ? "html" : /xml/.test(mime) ? "xml" : mime.startsWith("image/") ? mime.slice(6).split("+")[0] : mime.startsWith("text/") ? "txt" : "bin";
  return `${last}.${ext}`;
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 100);
    return () => clearInterval(t);
  }, []);
  return <>{(Math.max(0, now - since) / 1000).toFixed(1)} s</>;
}

export function ResponsePane({ tab }: { tab: Tab }) {
  const { res, failure, sentAt } = tab;
  return (
    <section className="pane" aria-label="Response" aria-busy={!!sentAt}>
      {res ? <Received key={tab.key} tab={tab} res={res} /> : (
        <>
          <header className="pane-head"><Tabs value="r" items={[{ value: "r", label: "Response" }]} onChange={() => {}} /></header>
          <div className="pane-body">
            {sentAt ? (
              <div className="empty"><p>Waiting for a response, <span className="num"><Elapsed since={sentAt} /></span></p><button className="btn outline" onClick={() => actions.cancel(tab.key)}>Cancel</button></div>
            ) : failure ? (
              <div className="empty" role="alert"><p className="bad">{failure.title}</p>{failure.detail && <p className="detail">{failure.detail}</p>}</div>
            ) : (
              <div className="empty"><p>Press <kbd>⌘</kbd> <kbd>↵</kbd> to send.</p></div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function Received({ tab, res }: { tab: Tab; res: Res }) {
  const [part, setPart] = useState<"body" | "headers">("body");
  const [raw, setRaw] = useState(false);
  const editor = useRef<EditorHandle>(null);
  const v = useMemo(() => view(res), [res]);
  const shown = raw || v.pretty === null ? v.text : v.pretty;
  const save = () => actions.saveResponse(tab.key, fileName(res));
  return (
    <>
      <header className="pane-head">
        <Tabs value={part} onChange={setPart} items={[{ value: "body", label: "Response" }, { value: "headers", label: "Headers", count: res.headers.length }]} />
        <div className="pane-tools">
          <span className={`status ${tone(res.status)}`}><i />{res.status} <span className="reason">{res.statusText}</span></span>
          <span className="num" title={`First byte after ${ms(res.firstByteMs)}`}>{ms(res.totalMs)}</span>
          <span className="num">{bytes(res.size)}</span>
          <span className="icons">
            {part === "body" && v.pretty !== null && <button className="text-btn" onClick={() => setRaw(!raw)}>{raw ? "Pretty" : "Raw"}</button>}
            {part === "body" && !!shown && <IconButton label="Find in Response" onClick={() => editor.current?.search()}><Search size={15} /></IconButton>}
            {part === "headers"
              ? <IconButton label="Copy Headers" onClick={() => actions.copy(res.headers.map(([k, x]) => `${k}: ${x}`).join("\n"), "headers")}><Copy size={15} /></IconButton>
              : !!shown && <IconButton label="Copy Response" onClick={() => actions.copy(shown, res.truncated ? "the part shown" : "response")}><Copy size={15} /></IconButton>}
            {res.size > 0 && <IconButton label="Save Response to a File" onClick={save}><Download size={15} /></IconButton>}
          </span>
        </div>
      </header>
      <div className="pane-body">
        {part === "headers" ? (
          <dl className="headers">{res.headers.map(([k, x], i) => <div key={i}><dt>{k}</dt><dd>{x}</dd></div>)}</dl>
        ) : res.image ? (
          <div className="image"><img src={res.image} alt="Response" /></div>
        ) : res.size === 0 ? (
          <div className="empty"><p>The response has no body.</p></div>
        ) : res.text === null ? (
          <div className="empty"><p>This is a binary file, {bytes(res.size)}.</p><button className="btn outline" onClick={save}>Save to a file</button></div>
        ) : (
          <>
            {res.truncated && <div className="banner">Showing the first 5 MB of {bytes(res.size)}.<button className="text-btn" onClick={save}>Save all of it</button></div>}
            <Editor ref={editor} label="Response Body" lang={v.lang} value={shown} onLink={(url) => actions.openLink(tab.key, url)} />
          </>
        )}
      </div>
    </>
  );
}
