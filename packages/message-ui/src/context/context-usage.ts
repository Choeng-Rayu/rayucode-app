/** What fills the context of a chat, as the engine tells it (API v1.25). */

export type ContextPartId =
  | "summary"
  | "messages"
  | "files"
  | "memories"
  | "built_in_tools"
  | "mcp_tools"
  | "skills"
  | "system_prompt"
  | "instruction_files";

export interface ContextPart {
  id: ContextPartId;
  label: string;
  tokens: number;
  items: Array<{ name: string; tokens: number }>;
}

export interface ContextUsage {
  model: string;
  window: number;
  used: number;
  /** The provider has counted `used`. Otherwise it is an estimate. */
  measured: boolean;
  parts: ContextPart[];
  /** When chats on this model are compacted by themselves. */
  autoCompact?: {
    at: number;
    automatic: number;
    chosen: boolean;
    priceStep?: number;
    sizes: number[];
  };
  /** Tokens that a compaction turns into a short summary. Old engines do not tell. */
  compactable?: number;
  tip?: string;
}

type Data = Readonly<Record<string, unknown>>;

const LABELS: Record<ContextPartId, string> = {
  summary: "Summary of earlier chat",
  messages: "Messages",
  files: "Files read",
  memories: "Memories",
  built_in_tools: "Built-in tools",
  mcp_tools: "MCP tools",
  skills: "Skills",
  system_prompt: "System prompt",
  instruction_files: "Instruction files",
};

const record = (value: unknown): Data | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Data) : undefined;
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : 0;
const text = (value: unknown): string => (typeof value === "string" ? value : "");
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** Reads the data of the runtime commands `context` and `autocompact`. */
export function readContextUsage(data: unknown): ContextUsage | null {
  const answer = record(data);
  const usage = record(answer?.context_usage);
  if (usage) {
    const auto = record(usage.auto_compact);
    const priceStep = count(auto?.price_step);
    return {
      model: text(usage.model),
      window: count(usage.window),
      used: count(usage.used),
      measured: usage.measured === true,
      parts: list(usage.parts).flatMap((entry) => {
        const part = record(entry);
        const id = text(part?.id) as ContextPartId;
        if (!part || !(id in LABELS)) return [];
        const items = list(part.items).flatMap((item) => {
          const { name, tokens } = record(item) ?? {};
          return text(name) ? [{ name: text(name), tokens: count(tokens) }] : [];
        });
        return [{ id, label: text(part.label) || LABELS[id], tokens: count(part.tokens), items }];
      }),
      ...(auto && count(auto.at)
        ? {
            autoCompact: {
              at: count(auto.at),
              automatic: count(auto.automatic),
              chosen: auto.chosen === true,
              sizes: list(auto.sizes).map(count).filter(Boolean),
              ...(priceStep ? { priceStep } : {}),
            },
          }
        : {}),
      compactable: count(usage.compactable),
      ...(text(usage.tip) ? { tip: text(usage.tip) } : {}),
    };
  }

  // Engines before v1.25 only estimate the parts.
  const parts = record(answer?.token_breakdown);
  const window = count(parts?.context_window) || count(answer?.context_window);
  if (!parts || !window) return null;
  const sizes: Array<[ContextPartId, unknown]> = [
    ["messages", parts.messages],
    ["files", parts.files],
    ["memories", parts.memory],
    ["built_in_tools", parts.builtin_tools ?? parts.tools],
    ["mcp_tools", parts.mcp_tools],
    ["skills", parts.skills],
    ["system_prompt", parts.system_base ?? parts.system],
    ["instruction_files", parts.instruction_files],
  ];
  return {
    model: "",
    window,
    used: count(parts.total_used),
    measured: false,
    parts: sizes
      .map(([id, tokens]) => ({ id, label: LABELS[id], tokens: count(tokens), items: [] }))
      .filter((part) => part.tokens > 0),
  };
}

/** Asks the engine. One that does not know `usage` yet sends everything. */
export async function loadContextUsage(
  ask: (args: string[]) => Promise<unknown>,
): Promise<ContextUsage | null> {
  try {
    return readContextUsage(await ask(["usage"]));
  } catch (error) {
    if (!/accepts only/i.test(error instanceof Error ? error.message : String(error))) throw error;
    return readContextUsage(await ask([]));
  }
}

/** What the AI gets instead of the messages that were compacted. */
export async function loadContextSummary(
  ask: (args: string[]) => Promise<unknown>,
): Promise<string> {
  const summary = text(record(await ask(["summary"]))?.summary);
  return summary || "Only the provider that has written this summary can read it.";
}

/** `359`, `3.9k`, `71.9k`, `187k`, `1M`, like in the terminal. */
export function shortTokens(tokens: number): string {
  const unit = (value: number, digits: number, name: string) =>
    `${Number(value.toFixed(digits))}${name}`;
  if (tokens < 1_000) return String(Math.round(tokens));
  if (tokens < 99_950) return unit(tokens / 1_000, 1, "k");
  if (tokens < 999_500) return unit(tokens / 1_000, 0, "k");
  return unit(tokens / 1_000_000, 2, "M");
}

export function contextPercent(usage: ContextUsage, tokens = usage.used): number {
  return usage.window > 0 ? (tokens / usage.window) * 100 : 0;
}

/** Rayu will soon compact this chat by itself. */
export function compactsSoon(usage: ContextUsage): boolean {
  const at = usage.autoCompact?.at ?? usage.window * 0.8;
  return usage.used >= at * 0.9;
}
