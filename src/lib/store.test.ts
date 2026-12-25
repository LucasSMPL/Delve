import { describe, expect, it } from "vitest";
import { reconcile, type Tab } from "./store";
import { emptyReq, type TreeNode } from "./types";

const A = emptyReq({ url: "https://a.co" });
const B = emptyReq({ url: "https://a.co/theirs" });
const mine = emptyReq({ url: "https://a.co/mine" });
const node = (id: string, request = A, name = "R"): TreeNode => ({ kind: "folder", id: "P", name: "P", children: [{ kind: "request", id, name, request }] });
const tab = (over: Partial<Tab> = {}): Tab => ({ key: "k", id: "P/R.json", name: "R", draft: A, saved: A, section: "params", ...over });

describe("reconcile", () => {
  it("takes outside edits when there is nothing to lose", () => {
    expect(reconcile([tab()], [node("P/R.json", B)])[0]).toMatchObject({ draft: B, saved: B, outside: false });
  });
  it("keeps unsaved changes and remembers the clash", () => {
    let t = reconcile([tab({ draft: mine })], [node("P/R.json", B)])[0];
    expect(t).toMatchObject({ draft: mine, saved: B, outside: true });
    t = reconcile([t], [node("P/R.json", B)])[0];
    expect(t.outside).toBe(true);
    expect(reconcile([tab({ draft: mine })], [node("P/R.json")])[0].outside).toBe(false);
    expect(reconcile([tab({ draft: mine })], [node("P/R.json", mine)])[0]).toMatchObject({ saved: mine, outside: false });
  });
  it("follows a rename, but not a lookalike that was already there", () => {
    expect(reconcile([tab()], [node("P/New.json", A, "New")], [node("P/R.json")])[0]).toMatchObject({ id: "P/New.json", name: "New" });
    expect(reconcile([tab()], [node("P/New.json")], [node("P/New.json")])[0].id).toBeNull();
  });
});
