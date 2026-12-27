import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";

import { App } from "@/App";
import { SettingsView } from "@/features/settings";
import {
  __dispatchHostMessageForTest,
  createQueryClient,
  handleMockRpcCall,
  mockPhone,
  useAppStore,
} from "@/lib";
import * as rpcClient from "@/lib/rpc-client";

const CONNECTED = { state: "connected" as const, capabilities: ["phone_v1"] };

const wait = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));

/** The engine has another status now. */
function engineIs(status: { state: "connected" | "reconnecting"; capabilities: string[] }) {
  act(() =>
    useAppStore.getState().applyHostMessage({ type: "rayucode.daemon.statusChanged", status }),
  );
}

const show = (page: React.ReactElement) =>
  render(<QueryClientProvider client={createQueryClient()}>{page}</QueryClientProvider>);

describe("Settings → Phone in VS Code", () => {
  let rpc: MockInstance<typeof rpcClient.callRpc>;
  const asked = () =>
    rpc.mock.calls.flatMap(([method, params]) => {
      const { command, args } = (params ?? {}) as { command?: string; args?: string[] };
      return method === "sessions.runtimeCommand" && command === "phone" ? [args] : [];
    });

  beforeEach(() => {
    mockPhone.answer(["off"]);
    mockPhone.phones.length = 0;
    rpc = vi.spyOn(rpcClient, "callRpc");
    useAppStore.setState({
      surface: "editorPanel",
      activeRoute: "settings",
      activeSettingsSection: "account",
      activeSessionId: "ses_vscode_shell",
      daemonStatus: CONNECTED,
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is not there with an engine from before", async () => {
    show(<SettingsView />);
    expect(await screen.findByTestId("settings-nav-phone")).toBeTruthy();
    engineIs({ state: "connected", capabilities: ["global_runtime_commands"] });
    expect(screen.queryByTestId("settings-nav-phone")).toBeNull();
    fireEvent.change(screen.getByLabelText("Filter settings"), { target: { value: "tailscale" } });
    expect(screen.queryAllByTestId(/^settings-nav-/)).toEqual([]);
    expect(asked()).toEqual([]);
  });

  it("connects a phone, without a chat", async () => {
    show(<SettingsView />);
    fireEvent.click(await screen.findByTestId("settings-nav-phone"));
    fireEvent.click(await screen.findByRole("button", { name: "Connect a phone" }));
    expect(await screen.findByTestId("phone-qr")).toBeTruthy();
    // No chat, although one is open.
    expect(rpc).toHaveBeenCalledWith("sessions.runtimeCommand", {
      command: "phone",
      args: ["pair"],
    });

    mockPhone.scan("Galaxy S24", "4821");
    expect(
      await screen.findByText("Does your phone show this number?", undefined, { timeout: 3_000 }),
    ).toBeTruthy();
    // The page gives the user a moment to read the number.
    await wait(700);
    fireEvent.click(screen.getByRole("button", { name: "Yes, this is my phone" }));
    expect(await screen.findByText("Your phone is connected.")).toBeTruthy();
    expect(asked()).toContainEqual(["confirm", "4821", "default"]);
    expect(
      screen.getByRole("switch", { name: "Let phones connect" }).getAttribute("aria-checked"),
    ).toBe("true");
  });

  it("shows why the engine has refused", async () => {
    show(<SettingsView />);
    fireEvent.click(await screen.findByTestId("settings-nav-phone"));
    const button = await screen.findByRole("button", { name: "Connect a phone" });
    rpc.mockImplementation((method, params) =>
      (params as { args?: string[] })?.args?.[0] === "pair"
        ? Promise.resolve({
            ok: false,
            command: "phone",
            code: "invalid_request",
            message: "invalid_request: The disk is full.",
          } as never)
        : (handleMockRpcCall(method, params as never, () => {}) as never),
    );
    fireEvent.click(button);
    expect((await screen.findByRole("alert")).textContent).toBe(
      "That did not work. The disk is full.",
    );
  });

  it("stays open while the engine restarts, and leaves with an engine from before", async () => {
    show(<SettingsView />);
    fireEvent.click(await screen.findByTestId("settings-nav-phone"));
    engineIs({ state: "reconnecting", capabilities: [] });
    expect(screen.getByTestId("settings-section-phone")).toBeTruthy();
    engineIs(CONNECTED);
    expect(screen.getByTestId("settings-section-phone")).toBeTruthy();

    engineIs({ state: "connected", capabilities: [] });
    expect(screen.queryByTestId("settings-section-phone")).toBeNull();
    expect(useAppStore.getState().activeSettingsSection).toBe("account");
  });

  it("does not wait for what the other pages show", async () => {
    rpc.mockImplementation((method, params) =>
      method.startsWith("settings.")
        ? new Promise(() => {})
        : (handleMockRpcCall(method, params as never, () => {}) as never),
    );
    useAppStore.setState({ activeSettingsSection: "phone" });
    show(<SettingsView />);
    expect(await screen.findByRole("button", { name: "Connect a phone" })).toBeTruthy();
  });

  it("opens from outside, also if the filter does not have it", async () => {
    show(<SettingsView />);
    fireEvent.change(await screen.findByLabelText("Filter settings"), {
      target: { value: "telemetry" },
    });
    expect(screen.queryByTestId("settings-nav-phone")).toBeNull();
    act(() => useAppStore.getState().openSettingsSection("phone"));
    expect(await screen.findByTestId("settings-section-phone")).toBeTruthy();
    expect(screen.getByLabelText<HTMLInputElement>("Filter settings").value).toBe("");
  });

  it("opens with a code, when the palette asks for it", async () => {
    useAppStore.setState({ activeRoute: "home", activeSettingsSection: "models" });
    show(<App />);
    await screen.findByTestId("home-page");
    act(() =>
      __dispatchHostMessageForTest({ type: "rayucode.host.command", command: "connectPhone" }),
    );
    expect(await screen.findByTestId("phone-qr", undefined, { timeout: 10_000 })).toBeTruthy();
    await waitFor(() => expect(asked()).toContainEqual(["pair"]));
    expect(useAppStore.getState()).toMatchObject({
      activeRoute: "settings",
      activeSettingsSection: "phone",
    });
  });
});
