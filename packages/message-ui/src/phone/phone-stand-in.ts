/**
 * An engine for tests and for the preview without one. It answers the command
 * `phone` like the contract of `phone_v1` says.
 */

export interface PhoneStandIn {
  on: boolean;
  name: string;
  port: number;
  addresses: string[];
  code?: { value: string; expires_at_ms: number };
  asking?: { name: string; number: string; expires_at_ms: number };
  phones: Array<{
    key: string;
    name: string;
    may: string;
    added_ms: number;
    seen_ms: number;
    online: boolean;
  }>;
  problem?: string;
  /** A phone scans the code. */
  scan: (name: string, number: string) => void;
  /** What the engine answers. An error if it refuses. */
  answer: (args: readonly string[]) => Record<string, unknown>;
}

/** As long as a real one, so that the QR code has its real size. */
const PUBLIC_KEY = "3q2-7wq0Vt1mJ8sYbR5uXc9LhEoKfGdNaPzTiMxSrQk";
const RIGHTS = ["plan", "default", "accept_edits", "full_manage"];
const CODE_LASTS_MS = 5 * 60_000;
const QUESTION_LASTS_MS = 3 * 60_000;

export function createPhoneStandIn(
  start: Partial<Omit<PhoneStandIn, "scan" | "answer">> = {},
): PhoneStandIn {
  let codes = 0;
  const refuse = (message: string): never => {
    throw new Error(`invalid_request: ${message}`);
  };
  const phoneWith = (key: string) =>
    engine.phones.find((phone) => phone.key === key) ?? refuse("This phone is not in the list.");
  const rightOf = (may: string) => (RIGHTS.includes(may) ? may : refuse("A phone cannot do that."));

  const commands: Record<string, (...args: string[]) => void> = {
    status: () => {},
    pair: () => {
      codes += 1;
      engine.on = true;
      // Nobody could use it.
      if (engine.problem) return;
      engine.code = {
        value: `Zk4mT9vQx2Lw7R${String(codes).padStart(2, "0")}`,
        expires_at_ms: Date.now() + CODE_LASTS_MS,
      };
    },
    stop_pairing: () => delete engine.code,
    confirm: (number, may) => {
      if (!engine.asking || engine.asking.number !== number) {
        return refuse("No phone shows this number.");
      }
      const now = Date.now();
      engine.phones.push({
        key: `phone-${engine.phones.length + 1}-${now}`,
        name: engine.asking.name,
        may: rightOf(may),
        added_ms: now,
        seen_ms: now,
        online: true,
      });
      delete engine.asking;
    },
    decline: () => delete engine.asking,
    may: (key, may) => {
      phoneWith(key).may = rightOf(may);
    },
    remove: (key) => {
      engine.phones.splice(engine.phones.indexOf(phoneWith(key)), 1);
    },
    on: () => {
      engine.on = true;
    },
    off: () => {
      engine.on = false;
      delete engine.code;
      delete engine.asking;
      delete engine.problem;
      for (const phone of engine.phones) phone.online = false;
    },
  };

  const engine: PhoneStandIn = {
    on: false,
    name: "MacBook Pro",
    port: 47820,
    addresses: ["192.168.0.7", "100.77.1.2"],
    phones: [],
    ...start,
    scan: (name, number) => {
      if (!engine.code) return;
      // It works once.
      delete engine.code;
      engine.asking = { name, number, expires_at_ms: Date.now() + QUESTION_LASTS_MS };
    },
    answer: ([command = "status", ...args]) => {
      const run = commands[command] ?? refuse(`There is no "phone ${command}".`);
      run(...args);
      const { on, name, port, addresses, code, asking, phones, problem } = engine;
      const places = addresses.map((address) => `${address}:${port}`).join(",");
      const link = `rayucode://pair?v=1&k=${PUBLIC_KEY}&c=${code?.value}&a=${places}&n=${encodeURIComponent(name)}`;
      return structuredClone({
        on,
        name,
        port,
        addresses,
        phones,
        ...(code ? { code: { link, expires_at_ms: code.expires_at_ms } } : {}),
        ...(asking ? { asking } : {}),
        ...(problem ? { problem } : {}),
      });
    },
  };
  return engine;
}
