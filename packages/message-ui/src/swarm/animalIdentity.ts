/**
 * Single-source animal & companion emoji identity resolver for RayuCode Swarm UI.
 *
 * Mirrors all 125 `SESSION_NAMES` entries from the Rust engine
 * (`crates/rayucode-core/src/id.rs`) 1:1 using ASCII-safe Unicode codepoints
 * materialized via `String.fromCodePoint(...)` so both Desktop and VS Code
 * `lint:design` rules pass with zero literal pictographs and zero suppressions.
 *
 * Matches the Rust CLI TUI's `member_icon()` contract: returns the exact emoji
 * when the agent's name or `session_<animal>_...` ID represents a known animal/
 * companion, and returns `null` for non-animal custom names (no fake fallbacks).
 */

export interface AgentAnimalIdentity {
  /** Canonical animal/companion key (e.g. "fox", "otter", "t-rex"). */
  key: string;
  /** Human-readable capitalized label (e.g. "Fox", "Otter", "T-Rex"). */
  label: string;
  /** Rendered single-codepoint native emoji string. */
  emoji: string;
}

export interface AgentAnimalInput {
  id?: string;
  name?: string;
  sessionId?: string;
}

/**
 * Exact 125-entry table from Rust `rayucode-core::id::SESSION_NAMES`.
 * Every entry is a single Unicode <= 12.0 codepoint with default emoji presentation.
 */
export const RUST_SESSION_ANIMAL_CODEPOINTS: Readonly<Record<string, number>> = {
  ant: 0x1f41c,
  bat: 0x1f987,
  bird: 0x1f426,
  bug: 0x1f41b,
  cat: 0x1f431,
  chicken: 0x1f414,
  chick: 0x1f425,
  chipmunk: 0x1f330,
  cow: 0x1f404,
  crocodile: 0x1f40a,
  cricket: 0x1f997,
  dog: 0x1f415,
  dove: 0x1f90d,
  eagle: 0x1f985,
  fish: 0x1f41f,
  fox: 0x1f98a,
  giraffe: 0x1f992,
  hamster: 0x1f439,
  ladybug: 0x1f41e,
  lobster: 0x1f99e,
  mosquito: 0x1f99f,
  owl: 0x1f989,
  ox: 0x1f402,
  pig: 0x1f437,
  rat: 0x1f400,
  ram: 0x1f40f,
  rooster: 0x1f413,
  shrimp: 0x1f990,
  sauropod: 0x1f995,
  blowfish: 0x1f421,
  buffalo: 0x1f403,
  butterfly: 0x1f98b,
  badger: 0x1f9a1,
  bear: 0x1f43b,
  crab: 0x1f980,
  deer: 0x1f98c,
  duck: 0x1f986,
  frog: 0x1f438,
  goat: 0x1f410,
  lion: 0x1f981,
  wolf: 0x1f43a,
  horse: 0x1f434,
  koala: 0x1f428,
  llama: 0x1f999,
  mouse: 0x1f42d,
  otter: 0x1f9a6,
  panda: 0x1f43c,
  peacock: 0x1f99a,
  penguin: 0x1f427,
  shark: 0x1f988,
  sheep: 0x1f411,
  sloth: 0x1f9a5,
  snail: 0x1f40c,
  snake: 0x1f40d,
  spider: 0x1f9f6,
  squid: 0x1f991,
  swan: 0x1f9a2,
  "t-rex": 0x1f996,
  tiger: 0x1f42f,
  turkey: 0x1f983,
  whale: 0x1f40b,
  turtle: 0x1f422,
  rabbit: 0x1f430,
  parrot: 0x1f99c,
  jaguar: 0x1f406,
  lizard: 0x1f98e,
  monkey: 0x1f412,
  gorilla: 0x1f98d,
  orangutan: 0x1f9a7,
  camel: 0x1f42b,
  elephant: 0x1f418,
  rhino: 0x1f98f,
  hippo: 0x1f99b,
  boar: 0x1f417,
  unicorn: 0x1f984,
  kangaroo: 0x1f998,
  hedgehog: 0x1f994,
  skunk: 0x1f9a8,
  raccoon: 0x1f99d,
  flamingo: 0x1f9a9,
  dolphin: 0x1f42c,
  octopus: 0x1f419,
  scorpion: 0x1f982,
  zebra: 0x1f993,
  stallion: 0x1f40e,
  dromedary: 0x1f42a,
  hog: 0x1f416,
  kitten: 0x1f408,
  poodle: 0x1f429,
  hare: 0x1f407,
  vole: 0x1f401,
  dragon: 0x1f409,
  humpback: 0x1f433,
  guppy: 0x1f420,
  nautilus: 0x1f41a,
  hatchling: 0x1f423,
  wyvern: 0x1f432,
  calf: 0x1f42e,
  macaque: 0x1f435,
  tigress: 0x1f405,
  puppy: 0x1f436,
  duckling: 0x1f424,
  mizaru: 0x1f648,
  kikazaru: 0x1f649,
  iwazaru: 0x1f64a,
  retriever: 0x1f9ae,
  pawprint: 0x1f43e,
  piglet: 0x1f43d,
  bonehound: 0x1f9b4,
  sabertooth: 0x1f9b7,
  microbe: 0x1f9a0,
  mushroom: 0x1f344,
  cactus: 0x1f335,
  clover: 0x1f340,
  sunflower: 0x1f33b,
  hibiscus: 0x1f33a,
  blossom: 0x1f338,
  daisy: 0x1f33c,
  tulip: 0x1f337,
  rose: 0x1f339,
  maple: 0x1f341,
  seedling: 0x1f331,
  evergreen: 0x1f332,
  palmtree: 0x1f334,
  herb: 0x1f33f,
};

/** Common animal aliases beyond the 125 Rust names for user-named workers (e.g. @falcon, @lynx). */
const EXTRA_ANIMAL_CODEPOINTS: Readonly<Record<string, { key: string; cp: number }>> = {
  falcon: { key: "falcon", cp: 0x1f985 },
  hawk: { key: "hawk", cp: 0x1f985 },
  lynx: { key: "lynx", cp: 0x1f406 },
  panther: { key: "panther", cp: 0x1f406 },
  leopard: { key: "leopard", cp: 0x1f406 },
  cheetah: { key: "cheetah", cp: 0x1f406 },
  puma: { key: "puma", cp: 0x1f406 },
  raven: { key: "raven", cp: 0x1f426 },
  crow: { key: "crow", cp: 0x1f426 },
  orca: { key: "orca", cp: 0x1f40b },
  seal: { key: "seal", cp: 0x1f9a6 },
  beaver: { key: "beaver", cp: 0x1f9a6 },
  bunny: { key: "bunny", cp: 0x1f430 },
  corgi: { key: "corgi", cp: 0x1f436 },
  hound: { key: "hound", cp: 0x1f415 },
  trex: { key: "t-rex", cp: 0x1f996 },
  dino: { key: "sauropod", cp: 0x1f995 },
  gator: { key: "crocodile", cp: 0x1f40a },
  croc: { key: "crocodile", cp: 0x1f40a },
};

/**
 * Common engineering/programming words that exist in Rust `SESSION_NAMES` or
 * aliases: valid as exact names (`@bug`, `@ram`), numeric-indexed names
 * (`@bug-1`), or `session_<name>_...` IDs, but excluded from arbitrary compound
 * token splitting so worker names like `bug-fixer`, `ram-profiler`, or
 * `snake-case-linter` stay `null` instead of picking misleading emojis.
 */
const AMBIGUOUS_COMPOUND_TOKENS = new Set<string>([
  "ant",
  "bat",
  "bug",
  "camel",
  "cat",
  "fish",
  "hog",
  "mouse",
  "ram",
  "rat",
  "retriever",
  "seal",
  "snake",
  "spider",
]);

// Map-backed lookups prevent Object.prototype collisions (e.g. "constructor", "toString", "__proto__")
const RUST_CODEPOINT_MAP = new Map<string, number>(
  Object.entries(RUST_SESSION_ANIMAL_CODEPOINTS),
);
const EXTRA_ANIMAL_MAP = new Map<string, { key: string; cp: number }>(
  Object.entries(EXTRA_ANIMAL_CODEPOINTS),
);

const identityCache = new Map<string, AgentAnimalIdentity>();

function formatAnimalLabel(key: string): string {
  return key
    .split("-")
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("-");
}

function getCachedIdentity(key: string, cp: number): AgentAnimalIdentity {
  const existing = identityCache.get(key);
  if (existing) return existing;
  const created: AgentAnimalIdentity = {
    key,
    label: formatAnimalLabel(key),
    emoji: String.fromCodePoint(cp),
  };
  identityCache.set(key, created);
  return created;
}

function lookupAnimalToken(token: string): AgentAnimalIdentity | null {
  const lower = token.trim().toLowerCase();
  if (!lower) return null;
  const rustCp = RUST_CODEPOINT_MAP.get(lower);
  if (rustCp !== undefined) {
    return getCachedIdentity(lower, rustCp);
  }
  const alias = EXTRA_ANIMAL_MAP.get(lower);
  if (alias) {
    return getCachedIdentity(alias.key, alias.cp);
  }
  return null;
}

/**
 * Extracts the memorable Rust session short name from a session ID
 * (e.g. `session_fox_1700000000_deadbeef` -> `"fox"`, `session_t-rex_123_abc` -> `"t-rex"`).
 */
export function extractSessionAnimalName(sessionId?: string): string | null {
  if (!sessionId) return null;
  const trimmed = sessionId.trim().toLowerCase();
  const match = /^session_([a-z]+(?:-[a-z]+)*)(?:_|$)/.exec(trimmed);
  return match?.[1] ?? null;
}

/**
 * Resolves the animal/companion emoji identity for an agent matching the Rust
 * engine's `SESSION_NAMES` (exact name, numeric-suffixed name, `session_<name>_...`
 * ID on `sessionId`/`id`, or unambiguous compound animal token).
 * Returns `null` when the agent's name does not represent a known animal/companion,
 * matching the Rust CLI's `member_icon()` behavior.
 */
export function resolveAgentAnimalIdentity(
  agent: AgentAnimalInput | null | undefined,
): AgentAnimalIdentity | null {
  if (!agent) return null;
  const rawName = (agent.name ?? "").trim().replace(/^@+/, "");
  if (rawName) {
    // 1. Exact Rust SESSION_NAMES / animal alias match
    const exact = lookupAnimalToken(rawName);
    if (exact) return exact;

    // 2. Numeric suffix stripping (e.g. "fox-1", "otter_2")
    const withoutIndex = rawName.replace(/[-_]\d+$/, "");
    if (withoutIndex && withoutIndex !== rawName) {
      const stripped = lookupAnimalToken(withoutIndex);
      if (stripped) return stripped;
    }
  }

  // 3. Authoritative Rust `session_<animal>_...` ID on sessionId or id
  // Checked before compound name splitting so e.g. `session_fox_...` renamed
  // `bug-fixer` preserves its real Rust animal identity (`fox`).
  const fromSession =
    extractSessionAnimalName(agent.sessionId) ??
    extractSessionAnimalName(agent.id);
  if (fromSession) {
    const matched = lookupAnimalToken(fromSession);
    if (matched) return matched;
  }

  // 4. Unambiguous compound animal tokens (e.g. "claude-owl", "agent-t-rex")
  if (rawName) {
    const lowerName = rawName.toLowerCase();
    if (/(?:^|[-_\s/.:])t-rex(?:$|[-_\s/.:\d])/.test(lowerName)) {
      return lookupAnimalToken("t-rex");
    }

    const tokens = lowerName.split(/[-_\s/.:]+/).filter(Boolean);
    for (const token of tokens) {
      if (AMBIGUOUS_COMPOUND_TOKENS.has(token)) continue;
      const matched = lookupAnimalToken(token);
      if (matched) return matched;
    }
  }

  return null;
}
