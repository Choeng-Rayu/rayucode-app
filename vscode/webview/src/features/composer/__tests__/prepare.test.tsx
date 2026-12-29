import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as rpcClient from "@/lib/rpc-client";
import { createQueryClient } from "@/lib";

import { HomePage, SessionComposer } from "../index";

describe("the connection to the AI before the first message", () => {
  let now = Date.now();
  beforeEach(() => {
    vi.spyOn(Date, "now").mockImplementation(() => (now += 1));
    now += 120_000;
  });
  afterEach(() => vi.restoreAllMocks());

  const watch = (ui: React.ReactElement) => {
    const rpc = vi.spyOn(rpcClient, "callRpc");
    render(<QueryClientProvider client={createQueryClient()}>{ui}</QueryClientProvider>);
    return () => rpc.mock.calls.filter(([, params]) => (params as { command?: string })?.command === "prepare").length;
  };
  const type = (value: string) => fireEvent.change(screen.getByTestId("composer-textarea"), { target: { value } });

  it("starts with a new chat, and not again with every letter", () => {
    const asked = watch(<HomePage />);
    expect(asked()).toBe(1);
    type("h");
    type("hi");
    expect(asked()).toBe(1);
  });

  it("starts with the first letter in a chat that is open, and again after a pause", () => {
    const asked = watch(<SessionComposer mode="workspace" sessionId="s1" />);
    expect(asked()).toBe(0);
    type("h");
    expect(asked()).toBe(1);
    now += 61_000;
    type("hi");
    expect(asked()).toBe(2);
  });
});
