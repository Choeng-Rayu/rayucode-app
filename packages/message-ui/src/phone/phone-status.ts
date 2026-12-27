/** What the engine tells about phones (capability `phone_v1`). */

export interface PairedPhone {
  key: string;
  name: string;
  /** One of {@link PHONE_RIGHTS}. */
  may: string;
  online: boolean;
  /** When it was connected for the last time. */
  seen: number;
}

export interface PhoneStatus {
  on: boolean;
  phones: PairedPhone[];
  /** What the QR code says. Only there while a phone can use it. */
  link?: string;
  /** A phone that waits for a yes. It shows the same number. */
  asking?: { name: string; number: string };
  /** Why no phone can connect, although phones may. */
  problem?: string;
  /** The computer is in no network, so no phone can find it. */
  noNetwork: boolean;
}

/** What a phone may do, from the least to the most. */
export const PHONE_RIGHTS: ReadonlyArray<{ may: string; label: string; about: string }> = [
  { may: "plan", label: "Only plans", about: "Only makes plans." },
  { may: "default", label: "Ask first", about: "Asks before changes and commands." },
  { may: "accept_edits", label: "Change files", about: "Changes files, asks before commands." },
  { may: "full_manage", label: "Everything", about: "Does everything without asking." },
];

type Data = Readonly<Record<string, unknown>>;

const record = (value: unknown): Data | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Data) : undefined;
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");
const time = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** Reads the data of the command `phone`. `null` if it is something else. */
export function readPhoneStatus(data: unknown): PhoneStatus | null {
  const answer = record(data);
  if (typeof answer?.on !== "boolean") return null;
  const link = text(record(answer.code)?.link);
  const asking = record(answer.asking);
  const number = text(asking?.number);
  const problem = text(answer.problem);
  const phones = Array.isArray(answer.phones) ? answer.phones : [];
  return {
    on: answer.on,
    phones: phones.flatMap((entry) => {
      const phone = record(entry);
      const key = text(phone?.key);
      if (!phone || !key) return [];
      return [
        {
          key,
          name: text(phone.name) || "Phone",
          may: text(phone.may),
          online: phone.online === true,
          seen: time(phone.seen_ms),
        },
      ];
    }),
    noNetwork: Array.isArray(answer.addresses) && answer.addresses.length === 0,
    ...(link ? { link } : {}),
    ...(number ? { asking: { name: text(asking?.name) || "Phone", number } } : {}),
    ...(problem ? { problem } : {}),
  };
}

const AGO = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** "just now", "5 minutes ago", "yesterday". */
export function timeAgo(at: number, now = Date.now()): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return AGO.format(-minutes, "minute");
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? AGO.format(-hours, "hour") : AGO.format(-Math.floor(hours / 24), "day");
}
