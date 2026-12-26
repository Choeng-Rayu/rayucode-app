import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ContextCircle,
  dismissCompactionNotice,
  noteContextFrame,
  readCompactionFrame,
  readContextUsage,
  refreshContextUsage,
  SessionContextPanel,
  shortTokens,
  useSessionContext,
  type ContextHost,
  type SessionContextPanelProps,
} from "../index";

/** The data of `context usage` for a chat with `used` tokens. */
const answer = (used: number, more: Record<string, unknown> = {}) => ({
  context_window: 1_000_000,
  context_usage: {
    model: "gpt-6.3-astra",
    window: 1_000_000,
    used,
    measured: true,
    auto_compact: {
      at: 245_000,
      automatic: 245_000,
      price_step: 272_000,
      sizes: [400_000, 600_000],
    },
    parts: [
      { id: "summary", label: "Summary of earlier chat", tokens: 2_100 },
      {
        id: "files",
        label: "Files read",
        tokens: used - 18_500,
        items: [
          { name: "src/api/orders.ts", tokens: 9_000 },
          { name: "README.md", tokens: 700 },
        ],
      },
      { id: "built_in_tools", label: "Built-in tools", tokens: 12_900 },
      { id: "system_prompt", label: "System prompt", tokens: 3_500 },
      { id: "from_the_future", label: "New", tokens: 5 },
    ],
    compactable: 61_200,
    ...more,
  },
});

type Answers = Partial<Record<"context" | "autocompact", (args: string[]) => unknown>>;

function hostWith(answers: Answers, compact: ContextHost["compact"] = vi.fn()) {
  const ask = vi.fn<ContextHost["ask"]>(async (_id, command, args) => answers[command]?.(args));
  return { ask, compact: compact as ContextHost["compact"] } satisfies ContextHost;
}

let chats = 0;
/** What is known of a chat outlives its panel, so every test has its own. */
const newChat = () => `chat_${++chats}`;

describe("the numbers of the engine", () => {
  it("are read, and unknown parts are left out", () => {
    const usage = readContextUsage(answer(80_000))!;
    expect(usage).toMatchObject({ window: 1_000_000, used: 80_000, measured: true });
    expect(usage.parts.map((part) => part.id)).toEqual([
      "summary",
      "files",
      "built_in_tools",
      "system_prompt",
    ]);
    expect(usage.autoCompact).toEqual({
      at: 245_000,
      automatic: 245_000,
      chosen: false,
      priceStep: 272_000,
      sizes: [400_000, 600_000],
    });
  });

  it("can come from an engine that only knows the older form", () => {
    const usage = readContextUsage({
      context_window: 200_000,
      token_breakdown: {
        total_used: 50_000,
        messages: 30_000,
        builtin_tools: 15_000,
        system_base: 5_000,
        files: 0,
      },
    })!;
    expect(usage).toMatchObject({ window: 200_000, used: 50_000, measured: false });
    expect(usage.parts.map((part) => [part.id, part.tokens])).toEqual([
      ["messages", 30_000],
      ["built_in_tools", 15_000],
      ["system_prompt", 5_000],
    ]);
    expect(readContextUsage({ message: "hello" })).toBeNull();
    expect(readContextUsage(null)).toBeNull();
  });

  it("are written like in the terminal", () => {
    expect([359, 3_900, 71_900, 187_400, 1_000_000, 1_050_000].map(shortTokens)).toEqual([
      "359",
      "3.9k",
      "71.9k",
      "187k",
      "1M",
      "1.05M",
    ]);
  });
});

describe("the context panel", () => {
  const ids = new Set<string>();
  const show = (host: ContextHost, props: Partial<SessionContextPanelProps> = {}) => {
    const sessionId = newChat();
    ids.add(sessionId);
    render(<SessionContextPanel sessionId={sessionId} host={host} {...props} />);
    return sessionId;
  };
  const olderEngine: Answers = {
    context: ([what]) => {
      if (what) throw new Error("This command accepts only status, show, or stats");
      return { token_breakdown: { context_window: 200_000, total_used: 50_000, messages: 50_000 } };
    },
  };
  afterEach(() => {
    ids.forEach(dismissCompactionNotice);
    ids.clear();
    vi.useRealTimers();
  });

  it("shows how full the context is and what fills it", async () => {
    show(hostWith({ context: () => answer(80_000) }));
    expect(await screen.findByText("8% used")).toBeTruthy();
    expect(screen.getByText("80k of 1M tokens")).toBeTruthy();
    expect(screen.getByText("auto-compact at 245k")).toBeTruthy();
    expect(screen.getByTestId("context-auto-compact-mark").style.left).toBe("24.5%");
    expect(within(screen.getByTestId("context-part-built_in_tools")).getByText("12.9k")).toBeTruthy();
    expect(screen.getByText("920k")).toBeTruthy();

    // Only parts with something inside open.
    expect(within(screen.getByTestId("context-part-system_prompt")).queryByRole("button")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Files read/ }));
    expect(screen.getByText("src/api/orders.ts")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Files read/ }));
    expect(screen.queryByText("src/api/orders.ts")).toBeNull();
  });

  it("lets the user read the summary that the AI works from", async () => {
    const host = hostWith({
      context: ([what]) =>
        what === "summary" ? { summary: "1. **Goal:** keep the API schema" } : answer(80_000),
    });
    const id = show(host);
    fireEvent.click(await screen.findByRole("button", { name: /Summary of earlier chat/ }));
    expect(await screen.findByText(/keep the API schema/)).toBeTruthy();
    expect(host.ask).toHaveBeenCalledWith(id, "context", ["summary"]);
  });

  it("reads the summary again after the next compaction", async () => {
    let summary = "the first summary";
    const id = show(
      hostWith({ context: ([what]) => (what === "summary" ? { summary } : answer(80_000)) }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Summary of earlier chat/ }));
    expect(await screen.findByText("the first summary")).toBeTruthy();
    summary = "the second summary";
    act(() => noteContextFrame({ ev: "compaction_ended", session_id: id }));
    expect(await screen.findByText("the second summary")).toBeTruthy();
    expect(screen.queryByText("the first summary")).toBeNull();
  });

  it("begins anew for another chat", async () => {
    const [first, second] = [newChat(), newChat()];
    const host = hostWith({
      context: ([what]) => (what === "summary" ? { summary: "of the first chat" } : answer(80_000)),
    });
    const { rerender } = render(<SessionContextPanel sessionId={first} host={host} />);
    fireEvent.click(await screen.findByRole("button", { name: /Summary of earlier chat/ }));
    expect(await screen.findByText("of the first chat")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("What the summary has to keep"), {
      target: { value: "the API schema" },
    });
    rerender(<SessionContextPanel sessionId={second} host={host} />);
    const keep = await screen.findByLabelText<HTMLInputElement>("What the summary has to keep");
    expect(keep.value).toBe("");
    expect(screen.queryByText("of the first chat")).toBeNull();
  });

  it("names the model that the sizes are for", async () => {
    const labelOf = (model: string) => (model === "gpt-6.3-astra" ? "GPT-6.3 Astra" : undefined);
    show(hostWith({ context: () => answer(80_000) }), { labelOf });
    expect(await screen.findByText("for GPT-6.3 Astra")).toBeTruthy();
    show(hostWith({ context: () => answer(80_000, { model: "new-model" }) }), { labelOf });
    expect(await screen.findByText("for new-model")).toBeTruthy();
  });

  it("says so if only the provider can read the summary", async () => {
    show(
      hostWith({ context: ([what]) => (what === "summary" ? { summary: null } : answer(80_000)) }),
    );
    fireEvent.click(await screen.findByRole("button", { name: /Summary of earlier chat/ }));
    expect(await screen.findByText(/Only the provider/)).toBeTruthy();
  });

  it("saves another size for the model, and says why a size is refused", async () => {
    const host = hostWith({
      context: () => answer(80_000),
      autocompact: ([size]) => {
        if (size === "600000") throw new Error("Choose 50k to 900k.");
        return answer(80_000, {
          auto_compact: { at: 400_000, automatic: 245_000, chosen: true, price_step: 272_000, sizes: [400_000, 600_000] },
        });
      },
    });
    const id = show(host);
    expect(await screen.findByText("Because above 272k this model costs more.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: "400k" }));
    expect(await screen.findByText("Above 272k this model costs more.")).toBeTruthy();
    expect(host.ask).toHaveBeenLastCalledWith(id, "autocompact", ["400000"]);
    expect(screen.getByRole("radio", { name: "400k" }).getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("radio", { name: "600k" }));
    expect(await screen.findByText("Choose 50k to 900k.")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "400k" }).getAttribute("aria-checked")).toBe("true");
  });

  it("compacts now and hands over what to keep", async () => {
    const compact = vi.fn(async () => ({ ok: true, outcomeFollows: true }));
    const onCompactStart = vi.fn();
    const onAnswer = vi.fn();
    const id = show(hostWith({ context: () => answer(80_000) }, compact), { onAnswer, onCompactStart });
    fireEvent.change(await screen.findByLabelText("What the summary has to keep"), {
      target: { value: "  the API schema " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Compact now" }));
    expect(onCompactStart).toHaveBeenCalledOnce();
    expect(compact).toHaveBeenCalledWith(id, "the API schema");
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Compacting" })).disabled).toBe(true);
    act(() => void readCompactionFrame({ ev: "compaction_ended", session_id: id, succeeded: true }));
    expect(screen.getByRole("button", { name: "Compact now" })).toBeTruthy();
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("tells why nothing was compacted", async () => {
    const onAnswer = vi.fn();
    show(
      hostWith({ context: () => answer(80_000) }, async () => ({ ok: false, error: "The AI is busy." })),
      { onAnswer },
    );
    fireEvent.click(await screen.findByRole("button", { name: "Compact now" }));
    await waitFor(() => expect(onAnswer).toHaveBeenCalledWith({ ok: false, message: "The AI is busy." }));
  });

  it("offers no compaction that would not help", async () => {
    show(hostWith({ context: () => answer(80_000, { compactable: 900 }) }));
    expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Compact now" })).disabled).toBe(true);
    expect(screen.getByText(/Nothing to gain yet/)).toBeTruthy();
  });

  it("says that a compaction waits for the end of the turn", async () => {
    const compact = vi.fn(async () => ({ ok: true, outcomeFollows: true }));
    const id = show(hostWith({ context: () => answer(80_000) }, compact), { turnRunning: true });
    expect(await screen.findByText(/^Frees about 61.2k\..*, as soon as the AI has finished\.$/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Compact now" }));
    expect(await screen.findByText(/^This chat is compacted as soon as/)).toBeTruthy();
    act(() => void readCompactionFrame({ ev: "turn_done", session_id: id }));
    expect(screen.getByText(/^Compacting the context/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Compacting" }).disabled).toBe(true);
  });

  it("does not ask an older engine for what it cannot do", async () => {
    show(hostWith(olderEngine));
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Compact now" });
    expect(button.disabled).toBe(false);
    expect(screen.queryByLabelText("What the summary has to keep")).toBeNull();
  });

  it("does not let an older engine compact during a turn", async () => {
    show(hostWith(olderEngine), { turnRunning: true });
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Compact now" });
    expect(button.disabled).toBe(true);
    expect(screen.getByText("The AI is working. You can compact when it has finished.")).toBeTruthy();
  });

  it("asks an older engine in the way it understands, and shows its errors", async () => {
    show(hostWith(olderEngine));
    expect(await screen.findByText("about 50k of 200k tokens")).toBeTruthy();
    expect(screen.queryByText(/Auto-compact/)).toBeNull();

    show(hostWith({ context: () => { throw new Error("Rayu daemon is not connected."); } }));
    expect(await screen.findByText("Rayu daemon is not connected.")).toBeTruthy();
  });
});

describe("live numbers", () => {
  function Circle({ sessionId, host }: { sessionId: string; host: ContextHost }) {
    return <ContextCircle usage={useSessionContext(sessionId, host).usage} />;
  }

  it("follow the chat, with one question however many places show them", async () => {
    vi.useFakeTimers();
    let used = 80_000;
    const host = hostWith({ context: () => answer(used) });
    const id = newChat();
    render(
      <>
        <Circle sessionId={id} host={host} />
        <SessionContextPanel sessionId={id} host={host} />
      </>,
    );
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByRole("button", { name: "Context: 8% used" })).toBeTruthy();
    expect(host.ask).toHaveBeenCalledTimes(1);

    // A turn reports its size again and again.
    used = 200_000;
    act(() => {
      for (let n = 0; n < 20; n += 1) noteContextFrame({ ev: "token_usage", session_id: id });
      noteContextFrame({ ev: "token_usage", session_id: "another chat" });
      noteContextFrame({ ev: "text_delta", session_id: id });
    });
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    expect(screen.getByRole("button", { name: "Context: 20% used" })).toBeTruthy();
    expect(host.ask).toHaveBeenCalledTimes(2);

    // Going back in a chat is the app's own doing. The engine sends no event.
    used = 100_000;
    act(() => refreshContextUsage(id));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByRole("button", { name: "Context: 10% used" })).toBeTruthy();

    // Nobody wants to wait for the result of a compaction.
    used = 30_000;
    act(() => noteContextFrame({ ev: "compaction_ended", session_id: id }));
    await act(() => vi.advanceTimersByTimeAsync(10));
    expect(screen.getByRole("button", { name: "Context: 3% used" })).toBeTruthy();
    vi.useRealTimers();
  });
});
