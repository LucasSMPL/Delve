import { useState } from "react";
import { formatJson } from "../lib/format";
import { actions, toast, type Section, type Tab } from "../lib/store";
import type { Auth, AuthType, BodyType, Req } from "../lib/types";
import { withParams } from "../lib/url";
import { Editor } from "./Editor";
import { BulkEdit, KeyValue } from "./KeyValue";
import { Picker, Tabs } from "./ui";

const BODY: { value: BodyType; label: string }[] = [
  { value: "none", label: "No Body" },
  { value: "json", label: "JSON" },
  { value: "form", label: "Form" },
  { value: "multipart", label: "Multipart" },
  { value: "xml", label: "XML" },
  { value: "text", label: "Text" },
];
const AUTH: { value: AuthType; label: string }[] = [
  { value: "none", label: "No Auth" },
  { value: "bearer", label: "Bearer Token" },
  { value: "basic", label: "Basic" },
  { value: "digest", label: "Digest" },
  { value: "apikey", label: "API Key" },
];

export function RequestPane({ tab }: { tab: Tab }) {
  const [bulk, setBulk] = useState(false);
  const { draft: r, section } = tab;
  const edit = (f: (r: Req) => Req) => actions.edit(tab.key, f);
  const on = (rows: { on: boolean }[]) => rows.filter((x) => x.on).length;
  const table = section === "params" || section === "headers";
  const format = () => {
    const text = formatJson(r.body.text);
    if (text === null) toast.error("That JSON has a mistake in it");
    else edit((x) => ({ ...x, body: { ...x.body, text } }));
  };

  return (
    <section className="pane" aria-label="Request">
      <header className="pane-head">
        <Tabs<Section>
          value={section}
          onChange={(s) => (setBulk(false), actions.section(tab.key, s))}
          items={[
            { value: "params", label: "Params", count: on(r.params) },
            { value: "headers", label: "Headers", count: on(r.headers) },
            { value: "body", label: "Body", dot: r.body.type !== "none" },
            { value: "auth", label: "Auth", dot: r.auth.type !== "none" },
            { value: "notes", label: "Notes", dot: !!r.notes },
          ]}
        />
        <div className="pane-tools">
          {table && <button className="text-btn" onClick={() => setBulk(!bulk)}>{bulk ? "Edit as Table" : "Edit as Text"}</button>}
          {section === "body" && (
            <>
              {r.body.type === "json" && r.body.text && <button className="text-btn" onClick={format}>Format</button>}
              <Picker label="Body Type" value={r.body.type} options={BODY} onChange={(type) => edit((x) => ({ ...x, body: { ...x.body, type } }))} />
            </>
          )}
          {section === "auth" && <Picker label="Auth Type" value={r.auth.type} options={AUTH} onChange={(type) => edit((x) => ({ ...x, auth: { ...x.auth, type } }))} />}
        </div>
      </header>
      <div className="pane-body">
        {table && bulk && (
          <BulkEdit key={section} noun={section === "params" ? "Param" : "Header"} rows={r[section]}
            onChange={(rows) => edit((x) => (section === "params" ? withParams(x, rows) : { ...x, headers: rows }))} />
        )}
        {section === "params" && !bulk && <KeyValue noun="Param" rows={r.params} onChange={(p) => edit((x) => withParams(x, p))} />}
        {section === "headers" && !bulk && <KeyValue noun="Header" rows={r.headers} onChange={(headers) => edit((x) => ({ ...x, headers }))} />}
        {section === "body" && <BodyEditor body={r.body} onChange={(b) => edit((x) => ({ ...x, body: { ...x.body, ...b } }))} />}
        {section === "notes" && (
          <textarea className="notes-field" value={r.notes} aria-label="Notes" placeholder="Limits, scopes, anything worth remembering about this request"
            onChange={(e) => edit((x) => ({ ...x, notes: e.target.value }))} />
        )}
        {section === "auth" && <AuthEditor auth={r.auth} onChange={(a) => edit((x) => ({ ...x, auth: { ...x.auth, ...a } }))} />}
      </div>
    </section>
  );
}

function BodyEditor({ body, onChange }: { body: Req["body"]; onChange: (b: Partial<Req["body"]>) => void }) {
  if (body.type === "none") {
    return (
      <div className="empty">
        <p>This request has no body.</p>
        <button className="btn outline" onClick={() => onChange({ type: "json" })}>Add JSON</button>
      </div>
    );
  }
  if (body.type === "form" || body.type === "multipart") {
    return <KeyValue noun="Field" files={body.type === "multipart"} rows={body.fields} onChange={(fields) => onChange({ fields })} />;
  }
  return <Editor label="Request Body" lang={body.type} value={body.text} onChange={(text) => onChange({ text })} placeholder={body.type === "json" ? '{ "name": "value" }' : ""} />;
}

function AuthEditor({ auth, onChange }: { auth: Auth; onChange: (a: Partial<Auth>) => void }) {
  const field = (label: string, key: "token" | "username" | "password" | "key" | "value") => (
    <label className="field">
      <span>{label}</span>
      <input value={auth[key]} spellCheck={false} autoCapitalize="off" autoCorrect="off" autoComplete="off" onChange={(e) => onChange({ [key]: e.target.value })} />
    </label>
  );
  if (auth.type === "none") return <div className="empty"><p>This request sends no credentials.</p></div>;
  return (
    <div className="fields">
      {auth.type === "bearer" && field("Token", "token")}
      {(auth.type === "basic" || auth.type === "digest") && <>{field("Username", "username")}{field("Password", "password")}</>}
      {auth.type === "apikey" && (
        <>
          {field("Name", "key")}
          {field("Value", "value")}
          <div className="field">
            <span>Send in</span>
            <Picker label="Send In" value={auth.in} options={[{ value: "header", label: "Header" }, { value: "query", label: "Query String" }]} onChange={(v) => onChange({ in: v })} />
          </div>
        </>
      )}
      <p className="note">Saved as plain text in this request's file.</p>
    </div>
  );
}
