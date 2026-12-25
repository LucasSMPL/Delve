import { Check, File, X } from "lucide-react";
import { useState } from "react";
import { backend } from "../lib/backend";
import type { Row } from "../lib/types";

const toText = (rows: Row[]) => rows.map((r) => `${r.on ? "" : "// "}${r.name}: ${r.value}`).join("\n");
const fromText = (s: string): Row[] =>
  s.split("\n").filter((l) => l.trim()).map((l) => {
    const on = !/^\s*\/\//.test(l);
    const t = l.replace(/^\s*\/\/\s?/, "");
    const i = t.indexOf(":");
    return { name: (i < 0 ? t : t.slice(0, i)).trim(), value: i < 0 ? "" : t.slice(i + 1).trim(), on };
  });

/** Rows as plain text, for pasting many at once. Lines starting with // are off. */
export function BulkEdit({ rows, onChange, noun }: { rows: Row[]; onChange: (r: Row[]) => void; noun: string }) {
  const [text, setText] = useState(() => toText(rows));
  return (
    <textarea
      className="bulk" autoFocus spellCheck={false} value={text} aria-label={`${noun}s as text`}
      placeholder={`name: value\n// name: value   (off)`}
      onChange={(e) => (setText(e.target.value), onChange(fromText(e.target.value)))}
    />
  );
}

export function KeyValue({ rows, onChange, noun, files }: { rows: Row[]; onChange: (r: Row[]) => void; noun: string; files?: boolean }) {
  const blank: Row = { name: "", value: "", on: true };
  const update = (i: number, over: Partial<Row>) => {
    const next = [...rows];
    next[i] = { ...(rows[i] ?? blank), ...over };
    onChange(next);
  };
  const pick = async (i: number) => {
    const path = await backend.pickFile();
    if (path) update(i, { value: path, file: true });
  };
  return (
    <div className="kv" role="group" aria-label={`${noun}s`}>
      {[...rows, blank].map((r, i) => {
        const real = i < rows.length;
        return (
          // Index keys keep focus when typing turns the blank row into a real one.
          <div key={i} className={`kv-row ${r.on ? "" : "off"}`}>
            {real ? (
              <button className="check" role="checkbox" aria-checked={r.on} aria-label={`Use ${r.name || noun}`} onClick={() => update(i, { on: !r.on })}>
                {r.on && <Check size={11} strokeWidth={3.5} />}
              </button>
            ) : <span />}
            <input value={r.name} placeholder={real ? "Name" : `Add ${noun}`} aria-label={`${noun} name`} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => update(i, { name: e.target.value })} />
            {r.file ? (
              <button className="file" onClick={() => pick(i)} title={r.value}><File size={12} />{r.value.split("/").pop() || "Choose a file"}</button>
            ) : (
              <input value={r.value} placeholder="Value" aria-label={`${noun} value`} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => update(i, { value: e.target.value })} />
            )}
            <span className="kv-actions">
              {files && real && (
                <button onClick={() => (r.file ? update(i, { file: undefined, value: "" }) : void pick(i))}>{r.file ? "Use text" : "Use file"}</button>
              )}
              {real && <button aria-label={`Remove ${r.name || noun}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}><X size={13} /></button>}
            </span>
          </div>
        );
      })}
    </div>
  );
}
