import { readPhoneStatus, type PhoneStatus } from "./phone-status";

/** Runs the command `phone` of the engine and returns the data of its answer. */
export type AskPhone = (args: string[]) => Promise<unknown>;

/** Where the user is on the way to a connected phone. */
export type PhoneStep =
  | { is: "start" }
  /** The engine is making a code. */
  | { is: "making" }
  | { is: "scan"; link: string }
  /** Nobody has scanned the code in time. */
  | { is: "ended" }
  /** A phone waits for a yes. It shows the same number. */
  | { is: "asking"; name: string; number: string }
  /** It has left, or nobody has said yes in time. */
  | { is: "missed"; name: string }
  | { is: "refused"; name: string }
  | { is: "connected"; name: string; key?: string };

export interface PhoneState {
  /** `null` until the engine has answered for the first time. */
  status: PhoneStatus | null;
  step: PhoneStep;
  /** The engine did not answer the last time. */
  silent: boolean;
  /** What the user has asked for is on its way. */
  busy: boolean;
  /** Why it did not work. */
  error: string | null;
}

export interface PhoneControl {
  get: () => PhoneState;
  subscribe: (listener: () => void) => () => void;
  /** For a page that shows this. Returns what to do when it closes. */
  open: () => () => void;
  /** Makes a QR code. */
  connect: () => void;
  cancel: () => void;
  /** Lets in the phone that shows this number. */
  letIn: (number: string) => void;
  refuse: () => void;
  /** The user has seen how it ended. */
  done: () => void;
  /** After a problem such as a port that is in use. */
  retry: () => void;
  turn: (on: boolean) => void;
  allow: (key: string, may: string) => void;
  remove: (key: string) => void;
}

const EVERY_MS = 1_000;
const START: PhoneStep = { is: "start" };

/** Another phone in the list is the one that has scanned the code. */
const waits = ({ is }: PhoneStep) =>
  is === "scan" || is === "ended" || is === "asking" || is === "missed";

function follow(step: PhoneStep, status: PhoneStatus, known: ReadonlySet<string>): PhoneStep {
  if (!status.on) return START;
  if (status.asking) return { is: "asking", ...status.asking };
  if (status.link) return { is: "scan", link: status.link };
  if (waits(step)) {
    const phone = status.phones.find(({ key }) => !known.has(key));
    if (phone) return { is: "connected", name: phone.name, key: phone.key };
  }
  switch (step.is) {
    case "scan":
      return { is: "ended" };
    case "asking":
      return { is: "missed", name: step.name };
    case "making":
      // With a problem there is no code yet, but the user still wants one.
      return status.problem ? step : START;
    case "connected":
      return step.key && !status.phones.some(({ key }) => key === step.key) ? START : step;
    default:
      return step;
  }
}

/** The SDK writes the kind of the error in front, such as `invalid_request: `. */
const reasonOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^[a-z_]+: /, "");

/**
 * What a page needs to connect a phone. It lives outside of React, so that a
 * command can ask for a code before the page is there.
 */
export function createPhoneControl(ask: AskPhone): PhoneControl {
  let state: PhoneState = {
    status: null,
    step: START,
    silent: false,
    busy: false,
    error: null,
  };
  const listeners = new Set<() => void>();
  /** The phones that were there before the code. */
  let known: ReadonlySet<string> = new Set();
  /** Phones may connect only because of the code. */
  let onForCode = false;
  /** Counts what the user has done. An older answer does not know about it. */
  let round = 0;
  let running: Promise<void> = Promise.resolve();
  let pages = 0;

  const change = (next: Partial<PhoneState>) => {
    state = { ...state, ...next };
    listeners.forEach((listener) => listener());
  };

  const show = (status: PhoneStatus, instead?: (next: PhoneStep) => PhoneStep) => {
    const next = follow(state.step, status, known);
    const step = instead ? instead(next) : next;
    if (!waits(state.step)) known = new Set(status.phones.map(({ key }) => key));
    if (step.is === "connected" || !status.on) onForCode = false;
    change({ status, step, silent: false, busy: false });
  };

  const look = async () => {
    if (state.busy) return;
    const asked = round;
    const status = await ask(["status"]).then(readPhoneStatus, () => null);
    if (asked !== round) return;
    if (!status) return change({ silent: true });
    const wanted = state.step.is === "making";
    show(status);
    // What stood in the way of a code is gone.
    if (wanted && state.step.is === "start") connect();
  };

  /** Does something. The engine answers with the status after it. */
  const run = (args: string[], instead?: (next: PhoneStep) => PhoneStep) => {
    if (state.busy) return running;
    round += 1;
    change({ busy: true, error: null });
    running = ask(args)
      .then((data) => {
        const status = readPhoneStatus(data);
        if (!status) throw new Error("");
        show(status, instead);
      })
      .catch((error: unknown) => {
        const step = state.step.is === "making" ? START : state.step;
        change({ busy: false, error: reasonOf(error), step });
        return look();
      });
    return running;
  };

  function connect(): void {
    // A phone that waits for an answer must not lose its place.
    if (state.busy || state.step.is === "asking") return;
    onForCode ||= state.status?.on === false;
    change({ step: { is: "making" } });
    void run(["pair"]);
  }

  /**
   * Ends the code. What is only on because of it goes off again, unless a phone
   * has used it and waits for an answer.
   */
  const end = async () => {
    if (state.step.is === "scan") {
      await run(["stop_pairing"], (next) => (next.is === "ended" ? START : next));
    }
    if (onForCode && state.step.is !== "asking") {
      onForCode = false;
      await run(["off"]);
    }
  };

  /** The page has closed, so nobody sees the code any more. */
  const leave = async () => {
    await running;
    // In development, React closes a page and opens it again at once.
    if (pages > 0) return;
    await end();
    if (pages === 0 && state.step.is !== "asking") change({ step: START, error: null });
  };

  const turn = (on: boolean) => {
    onForCode = false;
    void run([on ? "on" : "off"]);
  };

  return {
    get: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    open: () => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let open = true;
      pages += 1;
      const next = async () => {
        await look();
        // Only after the answer: a slow engine must not get more and more to do.
        if (open) timer = setTimeout(() => void next(), EVERY_MS);
      };
      void next();
      return () => {
        open = false;
        pages -= 1;
        clearTimeout(timer);
        void leave();
      };
    },
    connect,
    cancel: () => void end(),
    letIn: (number) => {
      const { step } = state;
      if (step.is !== "asking") return;
      void run(["confirm", number, "default"], (next) =>
        next.is === "missed" ? { is: "connected", name: step.name } : next,
      );
    },
    refuse: () => {
      const { step } = state;
      if (step.is !== "asking") return;
      void run(["decline"], (next) =>
        next.is === "missed" ? { is: "refused", name: step.name } : next,
      );
    },
    done: () => change({ step: START }),
    retry: () => (state.step.is === "making" ? connect() : void run(["on"])),
    turn,
    allow: (key, may) => void run(["may", key, may]),
    remove: (key) => void run(["remove", key]),
  };
}
