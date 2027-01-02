import { Channel, invoke, isTauri } from "@tauri-apps/api/core";
import type { Wire } from "./build";
import type { Look } from "./look";
import type { NewNode, Req } from "./types";

export interface Settings {
  layout: "side" | "stacked";
  followRedirects: boolean;
  verifyTls: boolean;
  siteIcons: boolean;
  checkUpdates: boolean;
  /** Language of the copy button, see code.ts. */
  copyAs: string;
  projectsDir: string;
}

export interface Res {
  status: number;
  statusText: string;
  version: string;
  url: string;
  headers: [string, string][];
  text: string | null;
  truncated: boolean;
  image: string | null;
  size: number;
  firstByteMs: number;
  totalMs: number;
}

export interface AgentState {
  /** What it calls itself, such as "claude-code". */
  name: string;
  connected: boolean;
  seen: number;
}

export interface Failure {
  title: string;
  detail: string;
}

type Call = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

export const inApp = isTauri();
// `pnpm dev` in a plain browser runs on an in-memory stand-in. Never bundled into the app.
const call: Call =
  !inApp && import.meta.env.DEV
    ? async (cmd, args) => (await import("./backend.dev")).devCall(cmd, args) as any
    : (cmd, args) => invoke(cmd, args);

export const backend = {
  getSettings: () => call<Settings>("get_settings"),
  setSettings: (settings: Settings) => call<void>("set_settings", { settings }),
  loadState: <T>(key: "session" | "history") => call<T | null>("load_state", { key }),
  saveState: (key: "session" | "history", value: unknown) => call<void>("save_state", { key, value }),
  loadTree: () => call<any[]>("load_tree"),
  createFolder: (parent: string, name: string, look?: Look) => call<string>("create_folder", { parent, name, look: look ?? null }),
  setLook: (id: string, look: Look) => call<void>("set_look", { id, look }),
  previewIcon: (site: string) => call<string | null>("preview_icon", { site }),
  findIcon: (id: string, site: string) => call<void>("find_icon", { id, site }),
  createRequest: (parent: string, name: string, request: Req) => call<string>("create_request", { parent, name, request }),
  saveRequest: (id: string, request: Req) => call<void>("save_request", { id, request }),
  importNodes: (nodes: NewNode[]) => call<string[]>("import_nodes", { nodes }),
  fetchFile: (url: string, header: [string, string] | null, verifyTls: boolean) =>
    call<{ status: number; url: string; text: string }>("fetch_file", { url, header, verifyTls }),
  rename: (id: string, name: string) => call<string>("rename_node", { id, name }),
  move: (id: string, parent: string, before: string | null) => call<string>("move_node", { id, parent, before }),
  remove: (id: string) => call<void>("delete_node", { id }),
  reveal: (id: string) => call<void>("reveal_node", { id }),
  send: (tab: string, w: Wire, s: Settings) =>
    call<Res>("send_request", { tab, request: { ...w, followRedirects: s.followRedirects, verifyTls: s.verifyTls } }),
  cancel: (tab: string) => call<void>("cancel_request", { tab }),
  closeTab: (tab: string) => call<void>("close_tab", { tab }),
  saveResponse: (tab: string, name: string) => call<boolean>("save_response", { tab, name }),
  pickFolder: () => call<string | null>("pick_folder"),
  pickFile: () => call<string | null>("pick_file"),
  mcpPath: () => call<string>("mcp_path"),
  agents: () => call<AgentState[]>("list_agents"),
  connectCursor: () => call<void>("connect_cursor"),
  version: () => call<string>("app_version"),
  checkUpdate: () => call<string | null>("check_update"),
  installUpdate: (onProgress: (done: number) => void) => {
    if (!inApp) return call<void>("install_update", { onProgress });
    const progress = new Channel<number>();
    progress.onmessage = onProgress;
    return call<void>("install_update", { progress });
  },
  restart: () => call<void>("restart_app"),
  showRelease: () => call<void>("show_release"),
  copy: (text: string) => call<void>("copy_text", { text }),
};
