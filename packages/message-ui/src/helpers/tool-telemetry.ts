export function readToolDurationMs(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

export function formatToolDuration(durationMs: number): string {
  if (durationMs < 1000) return `${durationMs}ms`;
  if (durationMs < 10_000) return `${(durationMs / 1000).toFixed(1)}s`;
  const seconds = Math.floor(durationMs / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes}m`;
}

export function splitBatchOutputSections(rawOutput: string) {
  const output = rawOutput.replace(/\r\n/g, "\n");
  const header = /^(?:\[batch timing: duration_ms=(\d+)(?: output_bytes=\d+)?\][ \t]+)?---[ \t]+\[(\d+)\][ \t]+([^\n]+?)[ \t]+---[ \t]*$/gm;
  const sections = [...output.matchAll(header)];
  return sections.map((section, position) => {
    const end = sections[position + 1]?.index ?? output.length;
    const body = output.slice(section.index + section[0].length, end);
    const text = (position === sections.length - 1
      ? body.replace(/\n\nCompleted: \d+ succeeded, \d+ failed\s*$/, "")
      : body).trim();
    return {
      index: Number(section[2]),
      tool: section[3].trim(),
      output: text,
      isError: /^error:/i.test(text),
      durationMs: readToolDurationMs(Number(section[1])),
    };
  });
}
