import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EngineBlockedPanel, type EngineBlock } from "../engine/EngineBlockedPanel";

function show(block: EngineBlock, more: { isTrying?: boolean; onSkip?: () => void } = {}) {
  const does = { onOpenSecurity: vi.fn(), onTryAgain: vi.fn() };
  render(
    <EngineBlockedPanel
      block={block}
      isTrying={false}
      components={{ Button: ({ variant: _look, ...rest }) => <button {...rest} /> }}
      {...does}
      {...more}
    />,
  );
  return does;
}

const button = (name: string) => screen.queryByRole("button", { name });

describe("EngineBlockedPanel", () => {
  it("tells step by step what to do about Smart App Control, and what that means", () => {
    const does = show("smart-app-control");
    expect(screen.getByRole("heading").textContent).toBe("Windows blocks the Rayu engine");
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByRole("status").textContent).toContain("Waiting");
    expect(screen.getByText(/no longer checks your other apps/)).toBeTruthy();
    fireEvent.click(button("Open Windows Security")!);
    fireEvent.click(button("Try again")!);
    expect(does.onOpenSecurity).toHaveBeenCalledTimes(1);
    expect(does.onTryAgain).toHaveBeenCalledTimes(1);
    expect(button("Continue without it")).toBeNull();
  });

  it.each([
    ["restart", "Restart your PC once"],
    ["other", "Windows does not start the Rayu engine"],
  ] as const)("does not send people to Smart App Control for %s", (block, title) => {
    show(block);
    expect(screen.getByRole("heading").textContent).toBe(title);
    expect(button("Open Windows Security")).toBeNull();
    expect(screen.queryByRole("status")).toBeNull();
    expect(button("Try again")).toBeTruthy();
  });

  it("can be left, and waits while the engine starts", () => {
    const onSkip = vi.fn();
    show("other", { isTrying: true, onSkip });
    expect((button("Trying...") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(button("Continue without it")!);
    expect(onSkip).toHaveBeenCalledTimes(1);
  });
});
