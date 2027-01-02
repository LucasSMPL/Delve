export interface Row {
  name: string;
  value: string;
  on: boolean;
  /** Multipart only: `value` is a path to upload. */
  file?: boolean;
}

export type BodyType = "none" | "json" | "text" | "xml" | "form" | "multipart";
export interface Body {
  type: BodyType;
  text: string;
  fields: Row[];
}

export type AuthType = "none" | "bearer" | "basic" | "digest" | "apikey";
export interface Auth {
  type: AuthType;
  token: string;
  username: string;
  password: string;
  key: string;
  value: string;
  in: "header" | "query";
}

export interface Req {
  method: string;
  url: string;
  params: Row[];
  headers: Row[];
  body: Body;
  auth: Auth;
  notes: string;
}

export type TreeNode =
  | { kind: "folder"; id: string; name: string; children: TreeNode[]; icon?: string | null; color?: string | null; site?: string | null; favicon?: string | null }
  | { kind: "request"; id: string; name: string; request: Req };

export type NewNode =
  | { kind: "folder"; name: string; children: NewNode[]; icon?: string; color?: string }
  | { kind: "request"; name: string; request: Req };

export const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

export const emptyAuth = (): Auth => ({
  type: "none", token: "", username: "", password: "", key: "", value: "", in: "header",
});

export const emptyReq = (over: Partial<Req> = {}): Req => ({
  method: "GET",
  url: "",
  params: [],
  headers: [],
  body: { type: "none", text: "", fields: [] },
  auth: emptyAuth(),
  notes: "",
  ...over,
});

export const row = (name: string, value = "", on = true): Row => ({ name, value, on });

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const rows = (v: unknown): Row[] =>
  Array.isArray(v)
    ? v.filter((r) => r && typeof r === "object").map((r) => ({
        name: str(r.name), value: str(r.value), on: r.on !== false, ...(r.file ? { file: true } : {}),
      }))
    : [];

/** Files can be edited by hand or by an older version, so fill whatever is missing. */
export function normalizeReq(v: any): Req {
  return {
    method: str(v?.method).toUpperCase() || "GET",
    url: str(v?.url),
    params: rows(v?.params),
    headers: rows(v?.headers),
    body: { type: v?.body?.type ?? "none", text: str(v?.body?.text), fields: rows(v?.body?.fields) },
    auth: { ...emptyAuth(), ...(v?.auth ?? {}) },
    notes: str(v?.notes),
  };
}
