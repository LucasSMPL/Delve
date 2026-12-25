import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { html } from "@codemirror/lang-html";
import { json } from "@codemirror/lang-json";
import { xml } from "@codemirror/lang-xml";
import { bracketMatching, codeFolding, foldGutter, foldKeymap, HighlightStyle, indentUnit, syntaxHighlighting } from "@codemirror/language";
import { highlightSelectionMatches, openSearchPanel, search, searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { drawSelection, EditorView, keymap, lineNumbers, placeholder as placeholderExt } from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";

export type Lang = "json" | "xml" | "html" | "text";

const colors = HighlightStyle.define([
  { tag: [t.propertyName, t.tagName], color: "var(--ink)" },
  { tag: [t.string, t.attributeValue], color: "var(--code-string)" },
  { tag: t.number, color: "var(--code-number)" },
  { tag: [t.bool, t.null, t.attributeName, t.keyword], color: "var(--code-literal)" },
  { tag: t.comment, color: "var(--faint)" },
]);

const lang = (l: Lang) => (l === "json" ? json() : l === "xml" ? xml() : l === "html" ? html() : []);

interface Props {
  value: string;
  lang: Lang;
  label: string;
  onChange?: (v: string) => void;
  placeholder?: string;
}

export interface EditorHandle {
  search(): void;
}

/** CodeMirror; read-only when there is no onChange. */
export const Editor = forwardRef<EditorHandle, Props>(function Editor({ value, lang: l, label, onChange, placeholder }, ref) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  const editable = !!onChange;

  useImperativeHandle(ref, () => ({ search: () => view.current && openSearchPanel(view.current) }));

  useEffect(() => {
    const v = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          lineNumbers(),
          codeFolding(),
          foldGutter({
            markerDOM(open) {
              const el = document.createElement("span");
              el.className = open ? "fold" : "fold closed";
              return el;
            },
          }),
          drawSelection(),
          highlightSelectionMatches(),
          search({ top: true }),
          syntaxHighlighting(colors),
          lang(l),
          indentUnit.of("  "),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({ "aria-label": label, spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
          EditorView.updateListener.of((u) => u.docChanged && change.current?.(u.state.doc.toString())),
          editable
            ? [history(), bracketMatching(), closeBrackets(), keymap.of([...closeBracketsKeymap, ...historyKeymap, indentWithTab]), placeholderExt(placeholder ?? "")]
            : [EditorState.readOnly.of(true)],
          // ⌘↵ sends the request, so CodeMirror's "insert blank line" must not take it.
          keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap.filter((k) => k.key !== "Mod-Enter")]),
        ],
      }),
    });
    view.current = v;
    return () => v.destroy();
    // `value` is synced below without rebuilding the editor.
  }, [l, editable, label, placeholder]);

  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);

  return <div className="editor" ref={host} />;
});
