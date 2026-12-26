import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { readContextUsage } from "../context/context-usage";
import { showContextUsage } from "../context/use-context-usage";
import {
  dismissCompactionNotice,
  forgetRunningCompactions,
  readCompactionFrame,
  requestCompaction,
  useCompactionNotice,
} from "../lib/compaction-notice";

const accepted = async () => ({ ok: true, outcomeFollows: true });
const ended = (session_id: string, succeeded = true) => ({
  ev: "compaction_ended",
  session_id,
  succeeded,
  trigger: "manual",
  message: succeeded
    ? "Context compacted: about 180,000 → 20,500 tokens."
    : "Compaction failed: the AI returned an empty summary. Nothing was changed.",
});
const shown = (sessionId: string) =>
  renderHook(({ id }) => useCompactionNotice(id), { initialProps: { id: sessionId } });

describe("compaction notice", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    ["a", "b"].forEach(dismissCompactionNotice);
    vi.useRealTimers();
  });

  it("shows that a compaction is running, then its result, and goes away", async () => {
    const chat = shown("a");
    await act(async () => {
      expect(await requestCompaction("a", accepted)).toBeNull();
    });
    expect(chat.result.current?.status).toBe("running");
    act(() => void vi.advanceTimersByTime(60_000));
    expect(chat.result.current?.status).toBe("running");

    act(() => void readCompactionFrame(ended("a")));
    expect(chat.result.current).toEqual({
      status: "success",
      message: "Context compacted: about 180,000 → 20,500 tokens.",
    });
    act(() => void vi.advanceTimersByTime(4_000));
    expect(chat.result.current).toBeNull();
  });

  it("belongs to its chat and waits there for the user", async () => {
    await requestCompaction("a", accepted);
    const chat = shown("b");
    expect(chat.result.current).toBeNull();
    act(() => void readCompactionFrame(ended("a")));
    act(() => void vi.advanceTimersByTime(60_000));
    expect(chat.result.current).toBeNull();

    chat.rerender({ id: "a" });
    expect(chat.result.current?.status).toBe("success");
  });

  it("keeps a failure until it is dismissed", () => {
    const chat = shown("a");
    act(() => void readCompactionFrame(ended("a", false)));
    act(() => void vi.advanceTimersByTime(60_000));
    expect(chat.result.current?.status).toBe("error");
    expect(chat.result.current?.message).toContain("Nothing was changed");
    act(() => dismissCompactionNotice("a"));
    expect(chat.result.current).toBeNull();
  });

  it("does not get stuck when the result is faster than the answer", async () => {
    const chat = shown("a");
    await act(async () => {
      await requestCompaction("a", async () => {
        readCompactionFrame(ended("a"));
        return { ok: true, outcomeFollows: true };
      });
    });
    expect(chat.result.current?.status).toBe("success");
  });

  it("leaves the answer to the caller when no result will follow", async () => {
    const chat = shown("a");
    const olderEngine = { ok: true, message: "Compacting: no" };
    await act(async () => {
      expect(await requestCompaction("a", async () => olderEngine)).toBe(olderEngine);
    });
    expect(chat.result.current).toBeNull();
  });

  it("stays when a second request is refused because one is running", async () => {
    const chat = shown("a");
    const refused = { ok: false, code: "busy" };
    await act(async () => {
      await requestCompaction("a", accepted);
      expect(await requestCompaction("a", async () => refused)).toBe(refused);
    });
    expect(chat.result.current?.status).toBe("running");
  });

  it("tells that it starts after the turn, and when it has started", async () => {
    const chat = shown("a");
    const usage = { context_usage: { window: 1_000_000, used: 80_000, compactable: 60_000 } };
    showContextUsage("a", readContextUsage(usage));
    await act(async () => {
      expect(await requestCompaction("a", accepted, { turnRunning: true })).toBeNull();
    });
    expect(chat.result.current?.message).toMatch(/as soon as the AI has finished/);
    act(() => void readCompactionFrame({ ev: "turn_done", session_id: "b" }));
    expect(chat.result.current?.message).toMatch(/as soon as the AI has finished/);

    act(() => void readCompactionFrame({ ev: "turn_done", session_id: "a" }));
    expect(chat.result.current?.status).toBe("running");
    expect(chat.result.current?.message).toMatch(/^Compacting/);
    act(() => void readCompactionFrame(ended("a")));
    expect(chat.result.current?.status).toBe("success");
  });

  it("clears up when it is refused just as the turn has ended", async () => {
    const chat = shown("a");
    const refused = { ok: false, error: "There is nothing to compact." };
    await act(async () => {
      const request = async () => {
        readCompactionFrame({ ev: "turn_done", session_id: "a" });
        return refused;
      };
      expect(await requestCompaction("a", request, { turnRunning: true })).toBe(refused);
    });
    expect(chat.result.current).toBeNull();
  });

  it("asks an older engine only between two turns, because it would not answer", async () => {
    const chat = shown("b");
    const request = vi.fn(accepted);
    await act(async () => {
      const refusal = await requestCompaction("b", request, { turnRunning: true });
      expect(refusal).toMatchObject({ ok: false, code: "busy" });
    });
    expect(request).not.toHaveBeenCalled();
    expect(chat.result.current).toBeNull();
    await act(async () => void (await requestCompaction("b", request)));
    expect(request).toHaveBeenCalledOnce();
  });

  it("clears up after a request that failed", async () => {
    const chat = shown("a");
    await act(async () => {
      await expect(
        requestCompaction("a", () => Promise.reject(new Error("no engine"))),
      ).rejects.toThrow("no engine");
    });
    expect(chat.result.current).toBeNull();
  });

  it("does not claim that it is running when the connection has ended", async () => {
    await requestCompaction("a", accepted);
    readCompactionFrame(ended("b", false));
    forgetRunningCompactions();
    expect(shown("a").result.current).toBeNull();
    expect(shown("b").result.current?.status).toBe("error");
  });

  it("ignores other frames", () => {
    expect(readCompactionFrame({ ev: "turn_done", session_id: "a" })).toBe(false);
    expect(readCompactionFrame({ ev: "compaction_ended" })).toBe(false);
  });
});
