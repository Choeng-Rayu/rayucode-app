import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = async () => {
  vi.resetModules();
  return await import("../lib/prompt-history");
};

describe("arrow up and down in the message input", () => {
  beforeEach(() => window.localStorage.clear());
  afterEach(cleanup);

  const open = async (options: { chat?: string; saved?: string[]; sent?: [string, string?][] }) => {
    const { rememberPrompt, usePromptHistory } = await load();
    for (const [text, chat] of options.sent ?? []) rememberPrompt(text, chat);
    function Input() {
      const [value, setValue] = React.useState("");
      const recall = usePromptHistory({
        chat: options.chat,
        getSavedPrompts: () => options.saved ?? [],
        onRecall: setValue,
      });
      return <textarea value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => void recall(e)} />;
    }
    render(<Input />);
    const input = screen.getByRole<HTMLTextAreaElement>("textbox");
    return {
      input,
      write: (value: string) => fireEvent.change(input, { target: { value } }),
      /** What stands in the input after the key. */
      press: (key: string, init = {}) => {
        fireEvent.keyDown(input, { key, ...init });
        return input.value;
      },
    };
  };

  it("goes through earlier prompts, and gives back what was being written", async () => {
    const { press, write } = await open({ sent: [["one"], ["two"]] });
    write("a new idea");
    expect(press("ArrowUp")).toBe("two");
    expect(press("ArrowUp")).toBe("one");
    expect(press("ArrowUp")).toBe("one");
    expect(press("ArrowDown")).toBe("two");
    expect(press("ArrowDown")).toBe("a new idea");
    expect(press("ArrowDown")).toBe("a new idea");
  });

  it("starts with this chat, then goes on with the other ones", async () => {
    const { press } = await open({
      chat: "a",
      saved: ["first here", "again"],
      sent: [["again", "b"], ["elsewhere", "b"], ["/bg", "a"]],
    });
    expect([1, 2, 3, 4, 5].map(() => press("ArrowUp"))).toEqual([
      "/bg", "again", "first here", "elsewhere", "elsewhere",
    ]);
  });

  it("starts again at the end after a prompt was changed", async () => {
    const { press, write } = await open({ sent: [["one"], ["two"]] });
    press("ArrowUp");
    press("ArrowUp");
    write("one more");
    expect(press("ArrowUp")).toBe("two");
    expect(press("ArrowDown")).toBe("one more");
  });

  it("first moves through the lines of a longer text", async () => {
    const { input, press, write } = await open({ sent: [["one"]] });
    write("line 1\nline 2");
    input.setSelectionRange(9, 9);
    expect(press("ArrowUp")).toBe("line 1\nline 2");
    input.setSelectionRange(0, 0);
    expect(press("ArrowUp")).toBe("one");
  });

  it("leaves selecting and shortcuts alone, and an empty history too", async () => {
    const { press } = await open({ sent: [["one"]] });
    for (const key of ["shiftKey", "altKey", "metaKey", "ctrlKey"]) {
      expect(press("ArrowUp", { [key]: true })).toBe("");
    }
    cleanup();
    window.localStorage.clear();
    expect((await open({})).press("ArrowUp")).toBe("");
  });

  it("remembers prompts after a restart, the last hundred", async () => {
    const { rememberPrompt } = await load();
    for (let i = 1; i <= 120; i++) rememberPrompt(`prompt ${i}`);
    const { listPrompts } = await load();
    expect(listPrompts()).toHaveLength(100);
    expect(listPrompts().at(-1)).toBe("prompt 120");
  });
});
