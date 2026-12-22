// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { EditorialMarkdown, MessageHostProvider } from "../index";

describe("localhost addresses in replies", () => {
  it("makes an address written as code open in the host's browser", () => {
    const host = {
      onOpenFile: vi.fn(),
      onOpenDiff: vi.fn(),
      onOpenExternalUrl: vi.fn(),
      onCopyText: vi.fn(),
    };
    render(
      <MessageHostProvider adapter={host}>
        <EditorialMarkdown content={"Open `http://127.0.0.1:7862/` or `npm run dev`."} />
      </MessageHostProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "http://127.0.0.1:7862/" }));
    expect(host.onOpenExternalUrl).toHaveBeenCalledWith("http://127.0.0.1:7862/", {
      preferSimpleBrowser: true,
    });
    expect(screen.queryByRole("button", { name: "npm run dev" })).toBeNull();
  });
});
