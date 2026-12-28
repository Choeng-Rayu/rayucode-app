import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { TurnView } from "../components/TurnView";
import {
  MessageHostProvider,
  type MessageHostAdapter,
} from "../adapter/MessageHostContext";
import { describeConnectionPhase } from "../lib/connection-phase";
import type { MessageTurn } from "../types";

afterEach(cleanup);

describe("describeConnectionPhase", () => {
  it("says in plain words what a turn waits for", () => {
    expect(describeConnectionPhase("connecting")).toBe("Connecting to Rayu...");
    expect(describeConnectionPhase("waiting for response")).toBe("Waiting for the model...");
    expect(describeConnectionPhase("retrying (2/3)")).toBe("Trying again (2 of 3)...");
  });

  it("shows the engine's own sentences as they are", () => {
    const text = "Connection temporarily unavailable — retrying in 4s...";
    expect(describeConnectionPhase(text)).toBe(text);
  });

  it("says nothing once the model answers", () => {
    for (const phase of ["streaming", "", " ", null, undefined]) {
      expect(describeConnectionPhase(phase)).toBeNull();
    }
  });
});

describe("a live turn before the first words", () => {
  const show = (connectionPhaseLabel: string | null) => {
    const turn: MessageTurn = {
      id: "turn_1",
      sessionId: "ses_1",
      userPrompt: "hi",
      workedDuration: "58s",
      isLive: true,
      notes: [],
      groups: [],
      answerIntro: "",
      answerBullets: [],
      timestamp: "just now",
      connectionPhaseLabel,
    };
    // Desktop and VS Code both show the live line below the chat.
    const host = {
      capabilities: { liveStatusPlacement: "footer" },
      onOpenFile: () => {},
      onOpenExternalUrl: () => {},
    } as unknown as MessageHostAdapter;
    render(
      <MessageHostProvider adapter={host}>
        <TurnView turn={turn} />
      </MessageHostProvider>,
    );
    return screen.getByRole("status").textContent;
  };

  it("does not claim that the model thinks while Rayu cannot connect", () => {
    const text = show("Connection temporarily unavailable — retrying in 4s...");
    expect(text).toContain("Connection temporarily unavailable");
    expect(text).not.toContain("Thinking");
  });

  it("says when it waits for the model", () => {
    const text = show("waiting for response");
    expect(text).toContain("Waiting for the model...");
    expect(text).not.toContain("Thinking");
  });

  it("shows what the model does once it answers", () => {
    const text = show("streaming");
    expect(text).toContain("Thinking...");
    expect(text).not.toContain("streaming");
  });
});
