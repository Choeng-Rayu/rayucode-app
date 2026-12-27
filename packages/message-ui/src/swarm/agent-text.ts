/**
 * The engine writes to agents, not to people. These functions take out of its
 * texts what a person wants to read. No React here: the VS Code host uses them too.
 */

const REPORT_INTROS: ReadonlyArray<[RegExp, AgentReport["outcome"]]> = [
  [/^(?:(?:agent|worker) \S+ )?(?:finished |completed )?their work(?: and is ready for more)?\.\s*/i, "done"],
  [/^(?:(?:agent|worker) \S+ )?(?:finished )?with status failed\.\s*/i, "failed"],
  [/^(?:(?:agent|worker) \S+ )?(?:crashed )?while working\.\s*/i, "failed"],
  [/^(?:agent|worker) \S+ stopped\.\s*/i, "stopped"],
];
const REPORT_HEADING = /^Recent output \(automatically captured\):\s*/i;
const NO_REPORT = /^No recent assistant output was captured\.\s*/i;
/** What the main agent may do next. The engine puts it behind every report. */
const REPORT_ADVICE =
  /\s*(?:Use (?:assign_task|summary\/read_context) (?:to|for) [\s\S]*|Use [a-z_/]*(?:\.{3}|…)|Any swarm task assignments they held [\s\S]*)$/;
/** The last mark can be cut off. */
const TOOL_MARK = /\s*\[Tool: [^\]\n]*(?:\]\s*|$)/;

export interface AgentReport {
  /** The last thing the agent said, which is its report. Can be empty. */
  text: string;
  outcome?: "done" | "failed" | "stopped";
}

/**
 * Reads what an agent said at the end of its work. The engine sends everything
 * the agent wrote, with a mark for each tool: the report comes after the last.
 */
export function readAgentReport(raw: string): AgentReport {
  let text = raw.trim();
  let outcome: AgentReport["outcome"];
  for (const [intro, how] of REPORT_INTROS) {
    if (!intro.test(text)) continue;
    outcome = how;
    text = text.replace(intro, "").replace(REPORT_ADVICE, "");
    text = NO_REPORT.test(text) ? "" : text.replace(REPORT_HEADING, "");
    break;
  }
  const parts = text.split(TOOL_MARK).filter((part) => part.trim());
  return { text: parts.at(-1)?.trim() ?? "", ...(outcome ? { outcome } : {}) };
}

/** "DM from fox: Look at this" is "Look at this": who wrote it is shown anyway. */
export function stripSender(text: string): string {
  return text
    .trim()
    .replace(/^(?:cross-swarm )?(?:DM|broadcast|#\S+) from [^:\n]{1,80}: ?/i, "");
}

/** Comes before the rules that the engine adds to the task of an agent. */
const TASK_RULES = "Authoritative assigned todo lane:";

/** The task as the user or the main agent wrote it, without those rules. */
export function cleanAgentTask(text: string): string {
  const task = text.split(TASK_RULES)[0]!.trim();
  // The engine cuts long texts, sometimes in the middle of that line.
  const start = task.search(/\sAuth[^\n]*(?:\.{3}|…)$/);
  return start >= 0 && TASK_RULES.startsWith(task.slice(start + 1).replace(/(?:\.{3}|…)$/, ""))
    ? task.slice(0, start).trim()
    : task;
}

/**
 * What an agent has said last, without the lines about the tools in between. The
 * engine puts a gear (2699) in front of those, and a cross (2717) in front of errors.
 */
export function spokenWords(tail: string): string {
  return tail
    .replace(/^\u2699 .*$/gm, "")
    .replace(/^\u2717 /gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Why something went wrong, without what only helps the support. */
export function cleanReason(text: string): string {
  return text
    .trim()
    .replace(/^(?:Error:\s*)+/i, "")
    .replace(/^Failed to spawn agent(?: for task assignment)?:\s*/i, "")
    .replace(/\s*(?:\(os error \d+\)|\brequest_id: \S+)\.?$/i, "")
    .trim();
}

/** Ids such as "session:session_otter_1798_15f3" are not for people. */
export function isTechnicalName(name: string | undefined): boolean {
  return !name?.trim() || /^(?:session|ses|swarm|swm)[:_]\S*$/i.test(name.trim());
}

/** The first line that says something, without the marks of Markdown. Code keeps its backticks. */
export function firstLine(text: string, maxChars = 180): string {
  const line =
    text
      .split(/\r?\n/)
      .map((part) =>
        part
          .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)+/i, "")
          .replace(/(\*\*|__)(.+?)\1/g, "$2")
          .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
          .replace(/\s+/g, " ")
          .trim(),
      )
      .find((part) => part && !/^(?:```|---+$|\|)/.test(part)) ?? "";
  if (line.length <= maxChars) return line;
  const sentence = new RegExp(`^.{30,${maxChars - 1}}?[.!?។](?=\\s)`, "u").exec(line)?.[0];
  if (sentence) return sentence;
  const cut = line.slice(0, maxChars - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > maxChars / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
