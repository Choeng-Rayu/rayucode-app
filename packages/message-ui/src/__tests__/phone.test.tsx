import { StrictMode } from "react";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { QRCodeSVG } from "qrcode.react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPhoneControl,
  createPhoneStandIn,
  PhonePanel,
  type PhonePanelComponents,
} from "../index";
import { readPhoneStatus, timeAgo } from "../phone/phone-status";

const COMPONENTS: PhonePanelComponents = {
  Button: ({ variant: _variant, size: _size, ...props }) => <button {...props} />,
  Switch: ({ checked, onCheckedChange, ...props }) => (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      onClick={() => onCheckedChange(!checked)}
      {...props}
    />
  ),
};

const NOW = new Date("2026-12-27T12:00:00Z").getTime();
const GALAXY = {
  key: "galaxy",
  name: "Galaxy S24",
  may: "default",
  added_ms: NOW - 86_400_000,
  seen_ms: NOW - 5 * 60_000,
  online: false,
};

type Start = Parameters<typeof createPhoneStandIn>[0];

/** The page in front of an engine that answers like the contract says. */
async function openPage(start: Start = {}) {
  const engine = createPhoneStandIn(start);
  const ask = vi.fn(async (args: string[]): Promise<unknown> => engine.answer(args));
  const phone = createPhoneControl(ask);
  const page = render(<PhonePanel phone={phone} components={COMPONENTS} />);
  await pass(0);
  return {
    engine,
    ask,
    phone,
    page,
    /** What the page has asked the engine to do. */
    done: () => ask.mock.calls.map(([args]) => args).filter(([command]) => command !== "status"),
  };
}

const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

async function press(name: string | RegExp, role = "button") {
  fireEvent.click(screen.getByRole(role, { name }));
  await pass(0);
}

const shown = () => screen.getByTestId("phone-panel").textContent;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("what the engine tells about phones", () => {
  it("is read from the answer, and unknown fields are ignored", () => {
    expect(
      readPhoneStatus({
        on: true,
        name: "MacBook Pro",
        port: 47820,
        addresses: ["192.168.0.7", "100.77.1.2"],
        code: { link: "rayucode://pair?v=1", expires_at_ms: NOW },
        asking: { name: "Galaxy S24", number: "4821", expires_at_ms: NOW },
        phones: [{ ...GALAXY, colour: "blue" }, { name: "without a key" }, null],
        problem: "Port 47820 is used by another program.",
        from_the_future: true,
      }),
    ).toEqual({
      on: true,
      link: "rayucode://pair?v=1",
      asking: { name: "Galaxy S24", number: "4821" },
      phones: [
        { key: "galaxy", name: "Galaxy S24", may: "default", online: false, seen: GALAXY.seen_ms },
      ],
      problem: "Port 47820 is used by another program.",
      noNetwork: false,
    });
    expect(readPhoneStatus({ on: false, addresses: [], phones: [] })).toEqual({
      on: false,
      phones: [],
      noNetwork: true,
    });
    for (const other of [null, undefined, "on", [], { data: {} }]) {
      expect(readPhoneStatus(other)).toBeNull();
    }
  });

  it("has times that people say", () => {
    const ago = (minutes: number) => timeAgo(NOW - minutes * 60_000, NOW);
    expect([0, 1, 59, 60, 23 * 60, 24 * 60, 3 * 24 * 60].map(ago)).toEqual([
      "just now",
      "1 minute ago",
      "59 minutes ago",
      "1 hour ago",
      "23 hours ago",
      "yesterday",
      "3 days ago",
    ]);
  });
});

describe("connecting a phone", () => {
  it("takes a code, a number and one yes", async () => {
    const { engine, ask, done } = await openPage();
    expect(ask).toHaveBeenCalledWith(["status"]);
    expect(shown()).toContain("Connect your phone");
    // The first time there is only one thing to do.
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);

    await press("Connect a phone");
    expect(done()).toEqual([["pair"]]);
    expect(shown()).toContain(
      "Open RayuCode on your phone, tap “Connect a computer” and scan this.",
    );
    expect(shown()).toContain("same Wi-Fi");
    expect(shown()).toContain("Tailscale on both");
    const { link } = readPhoneStatus(engine.answer(["status"]))!;
    expect(link).toMatch(/^rayucode:\/\/pair\?v=1&k=.+&c=.+&a=192\.168\.0\.7:47820,/);
    const { container } = render(<QRCodeSVG value={link!} marginSize={4} />);
    const drawing = (svg: Element) => [...svg.querySelectorAll("path")].map((p) => p.outerHTML);
    expect(drawing(screen.getByTestId("phone-qr"))).toEqual(
      drawing(container.querySelector("svg")!),
    );

    engine.scan("Galaxy S24", "4821");
    await pass(1_000);
    expect(shown()).toContain("“Galaxy S24” wants to connect.");
    expect(shown()).toContain("Does your phone show this number?");
    expect(screen.getByRole("img", { name: "4 8 2 1" }).textContent).toBe("4821");
    expect(screen.queryByTestId("phone-qr")).toBeNull();

    await pass(1_000);
    await press("Yes, this is my phone");
    expect(done().at(-1)).toEqual(["confirm", "4821", "default"]);
    expect(shown()).toContain("Your phone is connected.");
    expect(shown()).toContain("You can close this window.");
    const row = within(screen.getByTestId("phone-row"));
    expect(row.getByText("Galaxy S24")).toBeTruthy();
    expect(row.getByText("Connected")).toBeTruthy();
    expect(row.getByRole("radio", { name: "Ask first", checked: true })).toBeTruthy();
    expect(screen.getByRole("switch", { checked: true })).toBeTruthy();

    await press("Done");
    expect(shown()).toContain("Connect another phone");
  });

  it("lets nobody in without a yes", async () => {
    const { engine, done } = await openPage();
    await press("Connect a phone");
    engine.scan("Somebody", "1234");
    await pass(1_000);
    await press("No");
    expect(done().at(-1)).toEqual(["decline"]);
    expect(engine.phones).toEqual([]);
    expect(shown()).toContain("“Somebody” was not let in.");
    await press("New code");
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
  });

  it("does not take a click that was meant for the button before", async () => {
    const { engine, done } = await openPage();
    await press("Connect a phone");
    engine.scan("Galaxy S24", "4821");
    await pass(1_000);
    await pass(300);
    await press("Yes, this is my phone");
    expect(done()).toEqual([["pair"]]);

    // Another phone, another number: again time to read it.
    engine.asking = { ...engine.asking!, name: "Pixel 9", number: "7305" };
    await pass(700);
    expect(shown()).toContain("7305");
    await pass(300);
    await press("Yes, this is my phone");
    expect(done()).toEqual([["pair"]]);
    await pass(300);
    await press("Yes, this is my phone");
    expect(done().at(-1)).toEqual(["confirm", "7305", "default"]);
  });

  it("sends the number that is on the screen, not a newer one", async () => {
    const { engine, done } = await openPage();
    await press("Connect a phone");
    engine.scan("Galaxy S24", "4821");
    await pass(1_700);
    engine.asking = { ...engine.asking!, name: "Pixel 9", number: "7305" };
    await press("Yes, this is my phone");
    expect(done().at(-1)).toEqual(["confirm", "4821", "default"]);
    expect(engine.phones).toEqual([]);
    expect(screen.getByRole("alert").textContent).toBe(
      "That did not work. No phone shows this number.",
    );
    // The page has asked again, and shows who really waits.
    expect(shown()).toContain("“Pixel 9” wants to connect.");
  });

  it("says when the code has ended", async () => {
    const { engine } = await openPage();
    await press("Connect a phone");
    const first = engine.code!.value;
    delete engine.code;
    await pass(1_000);
    expect(shown()).toContain("The code has ended.");
    expect(shown()).toContain("same Wi-Fi on both, or Tailscale on both");
    await press("New code");
    expect(engine.code!.value).not.toBe(first);
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
  });

  it("says when a phone has left before the answer", async () => {
    const { engine } = await openPage();
    await press("Connect a phone");
    engine.scan("Galaxy S24", "4821");
    await pass(1_000);
    delete engine.asking;
    await pass(1_000);
    expect(shown()).toContain("“Galaxy S24” did not connect.");
    expect(screen.getByRole("button", { name: "New code" })).toBeTruthy();
  });

  it("notices that another app has said yes", async () => {
    const { engine } = await openPage({ on: true, phones: [GALAXY] });
    await press("Connect a phone");
    engine.scan("Pixel 9", "7305");
    await pass(1_000);
    engine.answer(["confirm", "7305", "default"]);
    await pass(1_000);
    expect(shown()).toContain("Your phone is connected.");
    // Removed somewhere else: then it is not true any more.
    engine.phones.pop();
    await pass(1_000);
    expect(shown()).not.toContain("Your phone is connected.");
  });

  it("shows a question that was there before the page", async () => {
    const { engine } = await openPage({
      on: true,
      asking: { name: "Galaxy S24", number: "4821", expires_at_ms: NOW + 60_000 },
    });
    expect(shown()).toContain("Does your phone show this number?");
    await pass(600);
    await press("Yes, this is my phone");
    expect(engine.phones.map(({ name }) => name)).toEqual(["Galaxy S24"]);
    expect(shown()).toContain("Your phone is connected.");
  });

  it("explains that this computer has no network, and goes on when it has one", async () => {
    const { engine, done } = await openPage({ addresses: [] });
    expect(shown()).toContain("Connect your phone");
    await press("Connect a phone");
    expect(screen.queryByTestId("phone-qr")).toBeNull();
    expect(shown()).toContain("This computer is not connected to a network.");
    engine.addresses = ["192.168.0.7"];
    await pass(1_000);
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
    expect(done()).toEqual([["pair"]]);
  });

  it("keeps the place of the keyboard, but never takes it from somewhere else", async () => {
    const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    const { engine } = await openPage();
    const button = screen.getByRole("button", { name: "Connect a phone" });
    button.focus();
    await press("Connect a phone");
    const step = screen.getByTestId("phone-step");
    expect(button.isConnected).toBe(false);
    expect(document.activeElement).toBe(step);

    // The user is typing in an editor next to this page now.
    hasFocus.mockReturnValue(false);
    step.blur();
    engine.scan("Galaxy S24", "4821");
    await pass(1_000);
    expect(shown()).toContain("Does your phone show this number?");
    expect(document.activeElement).toBe(document.body);
    hasFocus.mockRestore();
  });
});

describe("a port that is in use", () => {
  const problem = "Port 47820 is used by another program.";

  it("stands in the way of a code, until the user tries again", async () => {
    const { engine, done } = await openPage();
    engine.problem = problem;
    await press("Connect a phone");
    expect(shown()).toContain("Phones cannot connect right now.");
    expect(shown()).toContain(problem);
    expect(shown()).toContain("Close that program, then try again.");
    expect(screen.queryByTestId("phone-qr")).toBeNull();

    await pass(3_000);
    delete engine.problem;
    await press("Try again");
    expect(done()).toEqual([["pair"], ["pair"]]);
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
  });

  it("stands in the way of a code, until the engine finds it free", async () => {
    const { engine, done } = await openPage();
    engine.problem = problem;
    await press("Connect a phone");
    await pass(5_000);
    expect(done()).toEqual([["pair"]]);
    delete engine.problem;
    await pass(1_000);
    expect(done()).toEqual([["pair"], ["pair"]]);
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
  });

  it("comes before a code that nobody could use", async () => {
    const { engine } = await openPage();
    await press("Connect a phone");
    engine.problem = problem;
    await pass(1_000);
    expect(screen.queryByTestId("phone-qr")).toBeNull();
    expect(shown()).toContain(problem);
  });

  it("also keeps out the phones from before", async () => {
    const { engine, done } = await openPage({ on: true, phones: [GALAXY], problem });
    expect(shown()).toContain(problem);
    delete engine.problem;
    await press("Try again");
    expect(done()).toEqual([["on"]]);
    expect(shown()).toContain("Connect another phone");
  });
});

describe("a slow engine, and one that fails", () => {
  it("gets one question at a time, once a second", async () => {
    const { ask } = await openPage();
    expect(ask).toHaveBeenCalledTimes(1);
    await pass(3_000);
    expect(ask).toHaveBeenCalledTimes(4);

    let answer = (_status: unknown) => {};
    ask.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
    await pass(20_000);
    expect(ask).toHaveBeenCalledTimes(5);
    answer({ on: false, phones: [] });
    await pass(1_000);
    expect(ask).toHaveBeenCalledTimes(6);
  });

  it("shows that the code is on its way", async () => {
    const { engine, ask } = await openPage();
    let answer = () => {};
    ask.mockImplementationOnce(
      (args) => new Promise((resolve) => (answer = () => resolve(engine.answer(args)))),
    );
    await press("Connect a phone");
    await pass(4_000);
    expect(screen.getByLabelText("One moment")).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Cancel" }).disabled).toBe(true);
    answer();
    await pass(0);
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
  });

  it("cannot bring back what was before", async () => {
    const { ask } = await openPage();
    let late = (_status: unknown) => {};
    ask.mockImplementationOnce(() => new Promise((resolve) => (late = resolve)));
    await pass(1_000);
    await press("Connect a phone");
    late({ on: false, phones: [] });
    await pass(0);
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
  });

  it("is asked again until it answers", async () => {
    const { engine, ask } = await openPage({ on: true, phones: [GALAXY] });
    ask.mockImplementation(async () => {
      throw new Error("Rayu daemon is not connected.");
    });
    await pass(1_000);
    expect(shown()).toContain("RayuCode does not answer right now.");
    // What is known stays, but nothing can be done with it.
    expect(shown()).toContain("Galaxy S24");
    const list = () => screen.getByRole<HTMLFieldSetElement>("group");
    expect(list().disabled).toBe(true);
    await pass(5_000);
    ask.mockImplementation(async (args) => engine.answer(args));
    await pass(1_000);
    expect(shown()).toContain("Connect another phone");
    expect(list().disabled).toBe(false);
  });

  it("can fail from the start, and with something else than a status", async () => {
    const ask = vi.fn(async (): Promise<unknown> => null);
    render(<PhonePanel phone={createPhoneControl(ask)} components={COMPONENTS} />);
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
    await pass(0);
    expect(shown()).toContain("RayuCode does not answer right now.");
  });

  it("tells why something did not work, until the next try", async () => {
    const { ask } = await openPage();
    ask.mockImplementationOnce(async () => {
      throw new Error("internal: The disk is full.");
    });
    await press("Connect a phone");
    expect(screen.getByRole("alert").textContent).toBe("That did not work. The disk is full.");
    expect(shown()).toContain("Connect your phone");
    await press("Connect a phone");
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
  });
});

describe("the phones in the list", () => {
  it("say whether they are connected, and what they may do", async () => {
    const { done } = await openPage({
      on: true,
      phones: [
        GALAXY,
        { ...GALAXY, key: "pixel", name: "Pixel 9", online: true, may: "plan" },
        { ...GALAXY, key: "new", name: "iPhone 16", seen_ms: 0 },
      ],
    });
    const [galaxy, pixel, iphone] = screen.getAllByTestId("phone-row").map((row) => within(row));
    expect(galaxy.getByText("Last seen 5 minutes ago")).toBeTruthy();
    expect(iphone.getByText("Not connected")).toBeTruthy();
    expect(galaxy.getAllByRole("radio").map((right) => right.textContent)).toEqual([
      "Ask first",
      "Change files",
      "Everything",
    ]);
    expect(galaxy.getByText("Asks before changes and commands.")).toBeTruthy();
    expect(pixel.getByText("Connected")).toBeTruthy();
    expect(pixel.getByRole("radio", { name: "Only plans", checked: true })).toBeTruthy();

    fireEvent.click(galaxy.getByRole("radio", { name: "Everything" }));
    await pass(0);
    expect(done()).toEqual([["may", "galaxy", "full_manage"]]);
    expect(galaxy.getByRole("radio", { name: "Everything", checked: true })).toBeTruthy();
    expect(galaxy.getByText("Does everything without asking.")).toBeTruthy();
  });

  it("are removed after a second click", async () => {
    const { engine, done } = await openPage({ on: true, phones: [GALAXY] });
    await press("Remove Galaxy S24");
    expect(shown()).toContain("Remove this phone?");
    await press("Keep");
    expect(done()).toEqual([]);
    await press("Remove Galaxy S24");
    await press("Yes, remove Galaxy S24");
    expect(done()).toEqual([["remove", "galaxy"]]);
    expect(engine.phones).toEqual([]);
    expect(screen.queryByTestId("phone-row")).toBeNull();
  });
});

describe("the switch", () => {
  it("turns everything off and on, and the phones stay", async () => {
    const { done } = await openPage({ on: true, phones: [{ ...GALAXY, online: true }] });
    await press("Let phones connect", "switch");
    expect(done()).toEqual([["off"]]);
    expect(shown()).toContain("Phones are turned off.");
    expect(screen.getByTestId("phone-row").textContent).toContain("Last seen");
    await press("Turn on");
    expect(done()).toEqual([["off"], ["on"]]);
    expect(screen.getByRole("switch", { checked: true })).toBeTruthy();
  });

  it("is as it was before, when the user changes their mind about a code", async () => {
    const { engine, done } = await openPage();
    await press("Connect a phone");
    await press("Cancel");
    expect(done()).toEqual([["pair"], ["stop_pairing"], ["off"]]);
    expect(engine.on).toBe(false);
    expect(shown()).toContain("Connect your phone");
  });

  it("stays on if it was on", async () => {
    const { engine, done } = await openPage({ on: true, phones: [GALAXY] });
    await press("Connect a phone");
    await press("Cancel");
    expect(done()).toEqual([["pair"], ["stop_pairing"]]);
    expect(engine.on).toBe(true);
    expect(shown()).toContain("Connect another phone");
  });
});

describe("leaving the page", () => {
  it("ends the code, and asks nothing any more", async () => {
    const { ask, done, page } = await openPage();
    await press("Connect a phone");
    page.unmount();
    await pass(0);
    expect(done()).toEqual([["pair"], ["stop_pairing"], ["off"]]);
    const asked = ask.mock.calls.length;
    await pass(10_000);
    expect(ask).toHaveBeenCalledTimes(asked);
  });

  it("ends a code that was still being made", async () => {
    const { engine, ask, page } = await openPage();
    let answer = () => {};
    ask.mockImplementationOnce(
      (args) => new Promise((resolve) => (answer = () => resolve(engine.answer(args)))),
    );
    await press("Connect a phone");
    page.unmount();
    await pass(2_000);
    answer();
    await pass(0);
    expect(engine.code).toBeUndefined();
    expect(engine.on).toBe(false);
  });

  it("does not answer an open question", async () => {
    const { engine, done, page, phone } = await openPage();
    await press("Connect a phone");
    engine.scan("Galaxy S24", "4821");
    await pass(1_000);
    page.unmount();
    await pass(10_000);
    expect(done()).toEqual([["pair"]]);

    render(<PhonePanel phone={phone} components={COMPONENTS} />);
    await pass(700);
    await press("Yes, this is my phone");
    expect(engine.phones).toHaveLength(1);
  });

  it("starts from the beginning the next time", async () => {
    const { engine, page, phone } = await openPage();
    await press("Connect a phone");
    engine.scan("Galaxy S24", "4821");
    await pass(1_700);
    await press("Yes, this is my phone");
    page.unmount();
    await pass(0);
    render(<PhonePanel phone={phone} components={COMPONENTS} />);
    await pass(0);
    expect(engine.on).toBe(true);
    expect(shown()).toContain("Connect another phone");
  });
});

describe("a command that asks for a code", () => {
  it("works before the page is there", async () => {
    const engine = createPhoneStandIn();
    const phone = createPhoneControl(async (args) => engine.answer(args));
    phone.connect();
    // React opens the page twice in this mode.
    render(
      <StrictMode>
        <PhonePanel phone={phone} components={COMPONENTS} />
      </StrictMode>,
    );
    await pass(3_000);
    expect(screen.getByTestId("phone-qr")).toBeTruthy();
  });

  it("leaves a phone that waits for an answer alone", async () => {
    const { engine, done, phone } = await openPage();
    await press("Connect a phone");
    engine.scan("Galaxy S24", "4821");
    await pass(1_000);
    act(() => phone.connect());
    await pass(0);
    expect(done()).toEqual([["pair"]]);
    expect(shown()).toContain("“Galaxy S24” wants to connect.");
  });
});
