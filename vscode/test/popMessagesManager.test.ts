import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  RayuPopMessagesManager,
  type PopMessagesAuthSource,
} from "../host/notifications/popMessagesManager.js";

class FakeAuthSource extends EventEmitter implements PopMessagesAuthSource {
  token: string | null = null;
  async getPopMessageCredential(): Promise<string | null> {
    return this.token;
  }
}

function makeTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "rayu-vscode-pop-test-"));
}

test("RayuPopMessagesManager fetches ?product=vscode, emits newUnseen once, and persists markSeen", async () => {
  const dir = makeTempDir();
  try {
    const auth = new FakeAuthSource();
    auth.token = "jwt-token-1";
    const requests: Array<{ url: string; auth?: string; client?: string }> = [];

    const manager = new RayuPopMessagesManager({
      auth,
      authDirResolver: () => dir,
      apiBaseResolver: () => "https://api.rayucode.com/api",
      webBaseResolver: () => "https://rayucode.com",
      fetchImpl: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        requests.push({
          url: String(input),
          auth: headers.Authorization,
          client: headers["x-rayu-client"],
        });
        return new Response(
          JSON.stringify([
            {
              id: 101,
              title: "VS Code Update",
              body: "New **sidebar** controls.",
              tone: "info",
              ctaLabel: "Changelog",
              ctaUrl: "/changelog",
              imageUrl: null,
              updatedAt: "2026-12-07T09:00:00.000Z",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });

    const newUnseenBatches: number[][] = [];
    manager.on("newUnseen", (batch: Array<{ id: number }>) => {
      newUnseenBatches.push(batch.map((m) => m.id));
    });

    const snap1 = await manager.refresh();
    assert.equal(requests.length, 1);
    assert.equal(
      requests[0]?.url,
      "https://api.rayucode.com/api/pop-messages/active?product=vscode",
    );
    assert.equal(requests[0]?.auth, "Bearer jwt-token-1");
    assert.equal(requests[0]?.client, "vscode");
    assert.equal(snap1.active.length, 1);
    assert.equal(snap1.unseen.length, 1);
    assert.equal(snap1.active[0]?.ctaUrl, "https://rayucode.com/changelog");
    assert.deepEqual(newUnseenBatches, [[101]]);

    // Second refresh does not re-emit newUnseen for the already announced id.
    await manager.refresh();
    assert.deepEqual(newUnseenBatches, [[101]]);

    // Marking seen clears unseen and persists across manager restart.
    const afterSeen = manager.markSeen([101]);
    assert.equal(afterSeen.unseen.length, 0);
    assert.deepEqual(afterSeen.seenIds, [101]);

    const restarted = new RayuPopMessagesManager({
      auth,
      authDirResolver: () => dir,
      apiBaseResolver: () => "https://api.rayucode.com/api",
      webBaseResolver: () => "https://rayucode.com",
      fetchImpl: (async () =>
        new Response(
          JSON.stringify([{ id: 101, title: "VS Code Update", body: "x", tone: "info" }]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        )) as typeof fetch,
    });
    const snapRestarted = await restarted.refresh();
    assert.equal(snapRestarted.active.length, 1);
    assert.equal(snapRestarted.unseen.length, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("RayuPopMessagesManager authChanged mid-fetch forces fresh authenticated fetch and discards stale result", async () => {
  const dir = makeTempDir();
  try {
    const auth = new FakeAuthSource();
    auth.token = null;

    let releaseFirstFetch!: () => void;
    const firstFetchStarted = new Promise<void>((resolve) => {
      releaseFirstFetch = resolve;
    });
    let resolveFirstResponse!: (resp: Response) => void;
    const firstResponseGate = new Promise<Response>((resolve) => {
      resolveFirstResponse = resolve;
    });
    let callCount = 0;

    const manager = new RayuPopMessagesManager({
      auth,
      authDirResolver: () => dir,
      apiBaseResolver: () => "https://api.rayucode.com/api",
      webBaseResolver: () => "https://rayucode.com",
      initialDelayMs: 60_000,
      pollIntervalMs: 60_000,
      fetchImpl: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        callCount += 1;
        const headers = (init?.headers ?? {}) as Record<string, string>;
        if (callCount === 1) {
          assert.equal(headers.Authorization, undefined);
          releaseFirstFetch();
          return await firstResponseGate;
        }
        assert.equal(headers.Authorization, "Bearer fresh-jwt");
        return new Response(
          JSON.stringify([
            { id: 202, title: "Authenticated notice", body: "Signed-in body", tone: "success" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }) as typeof fetch,
    });

    manager.start();
    try {
      const slowAnon = manager.refresh();
      await firstFetchStarted;

      // Sign in while anonymous fetch is still in flight.
      auth.token = "fresh-jwt";
      const changedAfterAuth = new Promise<number[]>((resolve) => {
        manager.once("changed", (snap: { active: Array<{ id: number }> }) => {
          resolve(snap.active.map((m) => m.id));
        });
      });
      auth.emit("authChanged");

      const ids = await changedAfterAuth;
      assert.deepEqual(ids, [202]);

      // Now let the slower anonymous response arrive — it MUST NOT overwrite id 202.
      resolveFirstResponse(
        new Response(
          JSON.stringify([
            { id: 101, title: "Stale anon notice", body: "Old body", tone: "info" },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      );
      await slowAnon;
      assert.deepEqual(
        manager.getState().active.map((m) => m.id),
        [202],
      );
    } finally {
      manager.stop();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
