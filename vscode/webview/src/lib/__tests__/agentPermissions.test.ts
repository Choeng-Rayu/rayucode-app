import { beforeEach, describe, expect, it } from "vitest";

import { useAppStore } from "../app-store";

const S = "session_main_1798366835633_aa";
const store = () => useAppStore.getState();
const open = () =>
  (store().pendingPermissionsBySession[S] ?? []).map((item) => item.requestId);
const ask = (requestId: string, description: string) =>
  store().setPendingPermission({
    sessionId: S,
    requestId,
    toolName: "bash",
    description,
  });

describe("open questions of agents", () => {
  beforeEach(() => {
    useAppStore.setState({
      activeSessionId: S,
      pendingPermission: null,
      pendingPermissionBySession: {},
      pendingPermissionsBySession: {},
    });
    ask("own", "Run `ls`");
  });

  it("stay when the turn of the main agent ends", () => {
    ask("otter", "Worker otter: Run `ls`");
    ask("panda", "Worker panda: Run `ls`");
    store().endTurnPermissions(S);
    expect(open()).toEqual(["otter", "panda"]);
    expect(store().pendingPermission?.requestId).toBe("otter");
    expect(store().pendingPermissionBySession[S]?.requestId).toBe("otter");
  });

  it("leave nothing behind when only the main agent has asked", () => {
    store().endTurnPermissions(S);
    expect(open()).toEqual([]);
    expect(store().pendingPermission).toBeNull();
  });
});
