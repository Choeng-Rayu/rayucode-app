// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

import {
  MessageHostProvider,
  TurnNoticeCard,
  extractModelAccessBlockedFromFrame,
  normalizeTurnNotice,
  toModelAccessPromptPayload,
  type MessageHostAdapter,
} from "../index";

afterEach(() => {
  cleanup();
});

function createHost(overrides: Partial<MessageHostAdapter> = {}): MessageHostAdapter {
  return {
    onOpenFile: vi.fn(),
    onOpenDiff: vi.fn(),
    onOpenExternalUrl: vi.fn(),
    onCopyText: vi.fn(),
    ...overrides,
  };
}

describe("turn-notice Rayu-only classification and TurnNoticeCard UX", () => {
  it("shows clickable usage dashboard link and Use all credits CTA for week's / 5-hour pacing limits", () => {
    const notice = normalizeTurnNotice(
      "You've used this week's credit allowance. Resets in about 2 days.",
    );
    expect(notice.severity).toBe("limit");
    expect(notice.category).toBe("pacing_limit");
    expect(notice.reason).toBe("weekly_limit");
    expect(notice.canEnableUseAllCredits).toBe(true);
    expect(notice.message).toContain("Use all credits");
    expect(notice.message).toContain("remove 5-hour and weekly credit limits");
    expect(notice.message).toContain("https://rayucode.com/dashboard/usage");

    const onOpenExternalUrl = vi.fn();
    const onEnableUseAllCredits = vi.fn().mockResolvedValue(undefined);
    render(
      <MessageHostProvider
        adapter={createHost({ onOpenExternalUrl, onEnableUseAllCredits })}
      >
        <TurnNoticeCard notice={notice} />
      </MessageHostProvider>,
    );

    expect(screen.getByTestId("use-all-credits-btn")).toBeTruthy();
    expect(screen.getByTestId("open-usage-dashboard-btn")).toBeTruthy();
    fireEvent.click(screen.getByTestId("open-usage-dashboard-btn"));
    expect(onOpenExternalUrl).toHaveBeenCalledWith(
      "https://rayucode.com/dashboard/usage",
    );
  });

  it("classifies team's credit allowance as team-scoped pacing without personal Use all credits", () => {
    const notice = normalizeTurnNotice(
      "You've used your share of the team's credit allowance for this window — ask your team admin to turn off credit pacing.",
    );
    expect(notice.severity).toBe("limit");
    expect(notice.category).toBe("pacing_limit");
    expect(notice.scope).toBe("team");
    expect(notice.canEnableUseAllCredits).toBe(false);
  });

  it("keeps upstream quota_exceeded separate from Rayu monthly credit exhaustion with no billing URLs", () => {
    const notice = normalizeTurnNotice("upstream error: quota_exceeded");
    expect(notice.severity).toBe("limit");
    expect(notice.category).toBe("provider_limit");
    expect(notice.title).toBe("Model quota limit reached");
    expect(notice.actionUrl).toBeUndefined();
    expect(notice.secondaryUrl).toBeUndefined();
  });

  it("reads frame.notice.reason and preserves model_identity_verification_required end-to-end", () => {
    const blocked = extractModelAccessBlockedFromFrame(
      {
        ev: "turn_stopped",
        reason: "limit_reached",
        notice: {
          severity: "limit",
          category: "model_access",
          reason: "model_identity_verification_required",
          model_code: "rayu:frontier-x",
          action_url: "https://rayucode.com/dashboard/models/request/rayu%3Afrontier-x",
          message: "Verification required before using rayu:frontier-x",
        },
      },
      "Verification required before using rayu:frontier-x",
    );
    expect(blocked).not.toBeNull();
    expect(blocked?.code).toBe("model_identity_verification_required");
    expect(blocked?.modelCode).toBe("rayu:frontier-x");

    const notice = normalizeTurnNotice({
      notice: {
        severity: "limit",
        category: "model_access",
        reason: "model_identity_verification_required",
        title: "Identity verification required",
        message: "Verification required before using rayu:frontier-x",
        model_code: "rayu:frontier-x",
        action_url: "https://rayucode.com/dashboard/models/request/rayu%3Afrontier-x",
      },
    });
    const payload = toModelAccessPromptPayload(notice, "sess-1");
    expect(payload.accessStatus).toBe("identity_verification_required");
    expect(payload.modelCode).toBe("rayu:frontier-x");
  });

  it("strips trailing punctuation from inline URLs and never misclassifies transient 503 as rate_limit", () => {
    const serverOutage = normalizeTurnNotice({
      ev: "turn_stopped",
      reason: "failure",
      message: "HTTP 503: High demand right now",
      transient: true,
      request_id: "rv2_503",
    });
    expect(serverOutage.severity).toBe("error");
    expect(serverOutage.category).toBe("service_unavailable");
    expect(serverOutage.requestId).toBe("rv2_503");

    const teamDirectCloud = normalizeTurnNotice({
      ev: "turn_stopped",
      reason: "limit_reached",
      detail_code: "weekly_limit",
      scope: "team",
      message: "HTTP 429: Weekly pacing reached",
      retry_after_secs: 3600,
    });
    expect(teamDirectCloud.severity).toBe("limit");
    expect(teamDirectCloud.scope).toBe("team");
    expect(teamDirectCloud.canEnableUseAllCredits).toBe(false);

    const onOpenExternalUrl = vi.fn();
    render(
      <MessageHostProvider adapter={createHost({ onOpenExternalUrl })}>
        <TurnNoticeCard
          notice={{
            severity: "limit",
            category: "credit_limit",
            title: "Monthly credit limit reached",
            message: "Manage billing at https://rayucode.com/dashboard/plan.",
            transient: false,
          }}
        />
      </MessageHostProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "https://rayucode.com/dashboard/plan" }));
    expect(onOpenExternalUrl).toHaveBeenCalledWith("https://rayucode.com/dashboard/plan");
  });

  it("preserves rayu_custom admin model notices over 503/429, sanitizes ANSI, and promotes Switch model", () => {
    const notice = normalizeTurnNotice({
      ev: "turn_stopped",
      reason: "limit_reached",
      message:
        "HTTP 503: \u001b[31mClaude Opus maintenance\u001b[0m until 18:00 UTC — see https://status.rayucode.com.",
      rayu_custom: true,
      model_code: "claude-opus-4-6",
      transient: false,
      request_id: "rv2_custom",
    });
    expect(notice.severity).toBe("limit");
    expect(notice.category).toBe("custom_model_notice");
    expect(notice.title).toBe("Notice · claude-opus-4-6");
    expect(notice.message).toBe(
      "Claude Opus maintenance until 18:00 UTC — see https://status.rayucode.com.",
    );
    expect(notice.transient).toBe(false);
    expect(notice.requestId).toBe("rv2_custom");

    const onOpenExternalUrl = vi.fn();
    const onOpenModelPicker = vi.fn();
    const onRetry = vi.fn();
    render(
      <MessageHostProvider adapter={createHost({ onOpenExternalUrl, onOpenModelPicker })}>
        <TurnNoticeCard notice={notice} onRetry={onRetry} />
      </MessageHostProvider>,
    );

    expect(screen.getByTestId("turn-notice-card")).toBeTruthy();
    expect(screen.queryByTestId("turn-notice-retry-btn")).toBeNull();
    fireEvent.click(screen.getByTestId("switch-model-btn"));
    expect(onOpenModelPicker).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "https://status.rayucode.com" }));
    expect(onOpenExternalUrl).toHaveBeenCalledWith("https://status.rayucode.com");
  });

  it("distinguishes local engine disconnects from remote gateway connection timeouts", () => {
    const daemonDrop = normalizeTurnNotice("Connection to Rayu daemon lost");
    expect(daemonDrop.severity).toBe("error");
    expect(daemonDrop.category).toBe("network");
    expect(daemonDrop.reason).toBe("daemon_disconnected");
    expect(daemonDrop.title).toBe("Local engine disconnected");

    const gatewayTimeout = normalizeTurnNotice(
      "Failed to send Rayu gateway request\n  endpoint: https://gateway.rayucode.com/anthropic/v1/messages\n  request_id: rv2_4e104ba8a451402e8d30f81e8b00e7ab: error sending request for url (https://gateway.rayucode.com/anthropic/v1/messages): client error (Connect): operation timed out",
    );
    expect(gatewayTimeout.severity).toBe("error");
    expect(gatewayTimeout.category).toBe("network");
    expect(gatewayTimeout.reason).toBe("gateway_timeout");
    expect(gatewayTimeout.title).toBe("Can't reach Rayu");
    expect(gatewayTimeout.requestId).toBe("rv2_4e104ba8a451402e8d30f81e8b00e7ab");
  });

  it("says what happened and what to do for each way of getting no answer", () => {
    const send =
      "Failed to send Rayu gateway request\n  endpoint: https://gateway.rayucode.com/anthropic/v1/messages\n  request_id: rv2_1";
    const url =
      "error sending request for url (https://gateway.rayucode.com/anthropic/v1/messages)";
    for (const [text, reason, title] of [
      [`${send}: ${url}: client error (Connect): operation timed out`, "gateway_timeout", "Can't reach Rayu"],
      [`${send}: ${url}: client error (Connect): tcp connect error: Connection refused (os error 61)`, "gateway_unreachable", "Can't reach Rayu"],
      [`${send}: ${url}: client error (Connect): tcp connect error: No route to host (os error 65)`, "gateway_unreachable", "Can't reach Rayu"],
      [`${send}: ${url}: client error (Connect): dns error: failed to lookup address information: nodename nor servname provided, or not known`, "offline", "No internet connection"],
      [`${send}: ${url}: client error (Connect): invalid peer certificate: UnknownIssuer`, "untrusted_certificate", "This network blocks Rayu"],
      [`${send}: Initial response timeout: no response headers received within 720s`, "model_timeout", "The model took too long"],
      ["Rayu gateway stream idle timeout after 180s (request_id=rv2_1)", "model_timeout", "The model took too long"],
      ["Rayu gateway stream failed: error decoding response body: request or response body error: operation timed out", "connection_interrupted", "Connection interrupted"],
    ] as const) {
      const notice = normalizeTurnNotice(text);
      expect([notice.reason, notice.title], text).toEqual([reason, title]);
      expect(notice.category).toBe("network"); // this category has the Retry button
      expect(notice.transient).toBe(true);
      expect(notice.message).toContain("Your prompt and conversation history are safe.");
      expect(notice.message).not.toMatch(/gateway|header|http|\d+s/i);
    }
  });
});

describe("TurnNoticeCard button colours", () => {
  it("keeps the main button label readable and the other buttons outlined", () => {
    const notice = normalizeTurnNotice(
      '"gpt-6.3-astra" is not available on your plan.',
    );
    render(
      <MessageHostProvider adapter={createHost({ onOpenModelPicker: vi.fn() })}>
        <TurnNoticeCard notice={notice!} />
      </MessageHostProvider>,
    );
    const main = screen.getByTestId("upgrade-plan-btn");
    expect(main.textContent).toContain("Upgrade plan");
    expect(main.className).toContain("bg-brand");
    expect(main.className).toContain("text-brand-ink");
    for (const id of ["top-up-credits-btn", "switch-model-btn"]) {
      expect(screen.getByTestId(id).className).toContain("border-hairline-strong");
    }
  });
});
