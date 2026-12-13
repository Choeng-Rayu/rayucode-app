export type ToolVisualCategory =
  | "edit"
  | "read"
  | "search"
  | "list"
  | "shell"
  | "web"
  | "plan"
  | "workspace"
  | "docs"
  | "orchestration"
  | "failed";

export type ToolVisualIconKind =
  | "diff"
  | "read"
  | "search"
  | "session-search"
  | "folder"
  | "terminal"
  | "layers"
  | "globe"
  | "monitor"
  | "todo"
  | "memory"
  | "panel"
  | "message"
  | "mail"
  | "calendar"
  | "clock"
  | "swarm"
  | "code"
  | "mcp"
  | "docs"
  | "skill"
  | "wrench"
  | "image"
  | "sparkles";

export interface ToolVisualSpec {
  category: ToolVisualCategory;
  badgeLabel: string;
  iconKind: ToolVisualIconKind;
  /** High-contrast chromatic ink token usable directly on bg-canvas / bg-pane / bg-inset in Dark & Light */
  iconClass: string;
  /** Official Rayu semantic pill bg + fg classes */
  pillClass: string;
  /** Small status/accent dot background token */
  dotClass: string;
  /** Subtle colored accent text for verbs/highlights */
  accentTextClass: string;
}

const VISUAL_SPECS: Record<ToolVisualCategory, Omit<ToolVisualSpec, "iconKind" | "badgeLabel">> = {
  edit: {
    category: "edit",
    iconClass: "text-code-type",
    pillClass: "bg-pill-edit-bg text-pill-edit-fg",
    dotClass: "bg-code-type",
    accentTextClass: "text-code-type",
  },
  read: {
    category: "read",
    iconClass: "text-code-fn",
    pillClass: "bg-pill-read-bg text-pill-read-fg",
    dotClass: "bg-code-fn",
    accentTextClass: "text-code-fn",
  },
  search: {
    category: "search",
    iconClass: "text-office-excel",
    pillClass: "bg-pill-grep-bg text-pill-grep-fg",
    dotClass: "bg-office-excel",
    accentTextClass: "text-office-excel",
  },
  list: {
    category: "list",
    iconClass: "text-folder",
    pillClass: "bg-folder-soft text-folder",
    dotClass: "bg-folder",
    accentTextClass: "text-folder",
  },
  shell: {
    category: "shell",
    iconClass: "text-brand-text",
    pillClass: "bg-brand-softer text-brand-text",
    dotClass: "bg-brand",
    accentTextClass: "text-brand-text",
  },
  web: {
    category: "web",
    iconClass: "text-info",
    pillClass: "bg-info-soft text-info",
    dotClass: "bg-info",
    accentTextClass: "text-info",
  },
  plan: {
    category: "plan",
    iconClass: "text-code-num",
    pillClass: "bg-pill-think-bg text-pill-think-fg",
    dotClass: "bg-code-num",
    accentTextClass: "text-code-num",
  },
  workspace: {
    category: "workspace",
    iconClass: "text-warn",
    pillClass: "bg-warn-soft text-warn",
    dotClass: "bg-warn",
    accentTextClass: "text-warn",
  },
  docs: {
    category: "docs",
    iconClass: "text-code-str",
    pillClass: "bg-pill-done-bg text-pill-done-fg",
    dotClass: "bg-code-str",
    accentTextClass: "text-code-str",
  },
  orchestration: {
    category: "orchestration",
    iconClass: "text-code-type",
    pillClass: "bg-pill-grep-bg text-pill-grep-fg",
    dotClass: "bg-code-type",
    accentTextClass: "text-code-type",
  },
  failed: {
    category: "failed",
    iconClass: "text-diff-del-fg",
    pillClass: "bg-danger-soft text-diff-del-fg",
    dotClass: "bg-danger",
    accentTextClass: "text-diff-del-fg",
  },
};

function normalizeToolName(toolName?: string): string {
  if (!toolName) return "";
  return toolName.trim().toLowerCase().replace(/^functions\./, "");
}

export function isEditToolName(toolName?: string): boolean {
  const lower = normalizeToolName(toolName);
  if (!lower) return false;
  return (
    lower === "edit" ||
    lower === "edit_file" ||
    lower === "multiedit" ||
    lower === "multi_edit" ||
    lower === "write" ||
    lower === "write_file" ||
    lower === "apply_patch" ||
    lower === "patch" ||
    lower === "replace" ||
    lower === "notebook_edit" ||
    lower === "notebookedit"
  );
}

export function isEditStepLabel(label?: string): boolean {
  if (!label) return false;
  return /^(?:edited|wrote|patched|updated|created|deleted)\b/i.test(label.trim());
}

/**
 * Resolves the semantic icon, pill, and accent color tokens for any of the 45+
 * Rust engine tools (or falls back gracefully to inspecting a human display label).
 */
export function resolveToolVisual(
  toolName?: string,
  opts?: { displayCommand?: string; label?: string; isFailed?: boolean },
): ToolVisualSpec {
  const lower = normalizeToolName(toolName);

  let spec: ToolVisualSpec | null = null;

  if (lower) {
    if (isEditToolName(lower)) {
      const badgeLabel =
        lower === "write" || lower === "write_file"
          ? "Write"
          : lower === "apply_patch" || lower === "patch"
            ? "Patch"
            : "Edit";
      spec = { ...VISUAL_SPECS.edit, iconKind: "diff", badgeLabel };
    } else if (lower === "read" || lower === "read_file") {
      spec = { ...VISUAL_SPECS.read, iconKind: "read", badgeLabel: "Read" };
    } else if (lower === "list_files" || lower === "ls" || lower === "listdir") {
      spec = { ...VISUAL_SPECS.list, iconKind: "folder", badgeLabel: "Files" };
    } else if (
      lower === "agentgrep" ||
      lower === "search_files" ||
      lower === "grep" ||
      lower === "rg" ||
      lower === "glob" ||
      lower === "find_files"
    ) {
      spec = { ...VISUAL_SPECS.search, iconKind: "search", badgeLabel: "Search" };
    } else if (lower === "session_search" || lower === "conversation_search") {
      spec = {
        ...VISUAL_SPECS.plan,
        iconKind: "session-search",
        badgeLabel: "History",
      };
    } else if (lower === "bash" || lower === "run_command" || lower === "shell") {
      spec = { ...VISUAL_SPECS.shell, iconKind: "terminal", badgeLabel: "Shell" };
    } else if (lower === "bg") {
      spec = { ...VISUAL_SPECS.shell, iconKind: "layers", badgeLabel: "Background" };
    } else if (
      lower === "browser" ||
      lower.startsWith("browser_") ||
      lower === "webfetch" ||
      lower === "websearch" ||
      lower === "open"
    ) {
      spec = { ...VISUAL_SPECS.web, iconKind: "globe", badgeLabel: "Web" };
    } else if (lower === "macos_computer_use" || lower === "view_image") {
      spec = {
        ...VISUAL_SPECS.web,
        iconKind: lower === "view_image" ? "image" : "monitor",
        badgeLabel: lower === "view_image" ? "Image" : "Desktop",
      };
    } else if (lower === "todo" || lower === "todowrite") {
      spec = { ...VISUAL_SPECS.plan, iconKind: "todo", badgeLabel: "Plan" };
    } else if (lower === "memory") {
      spec = { ...VISUAL_SPECS.plan, iconKind: "memory", badgeLabel: "Memory" };
    } else if (lower === "panel" || lower === "side_panel" || lower === "applet") {
      spec = { ...VISUAL_SPECS.edit, iconKind: "panel", badgeLabel: "Panel" };
    } else if (lower === "ask_user_question" || lower === "user_response") {
      spec = { ...VISUAL_SPECS.edit, iconKind: "message", badgeLabel: "Prompt" };
    } else if (lower === "gmail") {
      spec = { ...VISUAL_SPECS.workspace, iconKind: "mail", badgeLabel: "Mail" };
    } else if (lower === "calendar") {
      spec = {
        ...VISUAL_SPECS.workspace,
        iconKind: "calendar",
        badgeLabel: "Calendar",
      };
    } else if (lower === "schedule" || lower === "integration_tools") {
      spec = {
        ...VISUAL_SPECS.workspace,
        iconKind: "clock",
        badgeLabel: lower === "schedule" ? "Schedule" : "Integration",
      };
    } else if (lower === "rayu_docs") {
      spec = { ...VISUAL_SPECS.docs, iconKind: "docs", badgeLabel: "Docs" };
    } else if (lower === "skill_manage" || lower === "skill") {
      spec = { ...VISUAL_SPECS.docs, iconKind: "skill", badgeLabel: "Skill" };
    } else if (
      lower === "selfdev" ||
      lower === "desktop_selfdev" ||
      lower === "maintainer_feedback"
    ) {
      spec = { ...VISUAL_SPECS.docs, iconKind: "wrench", badgeLabel: "Tooling" };
    } else if (lower === "swarm") {
      spec = {
        ...VISUAL_SPECS.orchestration,
        iconKind: "swarm",
        badgeLabel: "Swarm",
      };
    } else if (lower === "overnight" || lower === "ambient") {
      spec = {
        ...VISUAL_SPECS.orchestration,
        iconKind: "clock",
        badgeLabel: "Automation",
      };
    } else if (lower === "codemode" || lower === "batch") {
      spec = {
        ...VISUAL_SPECS.orchestration,
        iconKind: "code",
        badgeLabel: lower === "codemode" ? "Codemode" : "Batch",
      };
    } else if (lower.startsWith("mcp")) {
      spec = { ...VISUAL_SPECS.orchestration, iconKind: "mcp", badgeLabel: "MCP" };
    } else if (
      lower === "write_excel" ||
      lower === "read_excel" ||
      lower === "write_word" ||
      lower === "read_word" ||
      lower === "create_powerpoint" ||
      lower === "read_powerpoint"
    ) {
      spec = { ...VISUAL_SPECS.docs, iconKind: "docs", badgeLabel: "Document" };
    }
  }

  // Fallback inference from human-readable label / display command (e.g. legacy history steps)
  if (!spec) {
    const hint = `${opts?.label ?? ""} ${opts?.displayCommand ?? ""}`.trim().toLowerCase();
    if (/^(?:edited|wrote|patched|updated|apply patch|notebook edit)\b|\bgit diff\b/.test(hint)) {
      spec = {
        ...VISUAL_SPECS.edit,
        iconKind: "diff",
        badgeLabel: hint.startsWith("wrote") ? "Write" : hint.includes("diff") ? "Diff" : "Edit",
      };
    } else if (/^(?:read|inspected|explored)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.read, iconKind: "read", badgeLabel: "Read" };
    } else if (/^(?:searched|found files|grep|rg)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.search, iconKind: "search", badgeLabel: "Search" };
    } else if (/^(?:listed|directory)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.list, iconKind: "folder", badgeLabel: "Files" };
    } else if (/^(?:loaded skill|skill:)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.docs, iconKind: "skill", badgeLabel: "Skill" };
    } else if (/\b(?:browser|fetched|web|url|http)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.web, iconKind: "globe", badgeLabel: "Web" };
    } else if (/\b(?:todo|task list|plan|memory)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.plan, iconKind: "todo", badgeLabel: "Plan" };
    } else if (/\b(?:test|build|lint|git|command|shell|cargo|pnpm|npm|pytest)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.shell, iconKind: "terminal", badgeLabel: "Shell" };
    } else if (/\b(?:preview|image|slide|presentation)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.plan, iconKind: "image", badgeLabel: "Preview" };
    } else if (/\b(?:swarm|worker|agent)\b/.test(hint)) {
      spec = { ...VISUAL_SPECS.orchestration, iconKind: "swarm", badgeLabel: "Swarm" };
    } else {
      spec = { ...VISUAL_SPECS.shell, iconKind: "sparkles", badgeLabel: "Tool" };
    }
  }

  if (opts?.isFailed) {
    return {
      ...spec,
      category: "failed",
      iconClass: VISUAL_SPECS.failed.iconClass,
      pillClass: VISUAL_SPECS.failed.pillClass,
      dotClass: VISUAL_SPECS.failed.dotClass,
      accentTextClass: VISUAL_SPECS.failed.accentTextClass,
    };
  }

  return spec;
}
