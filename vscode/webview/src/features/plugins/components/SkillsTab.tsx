import { useOperationAvailable } from "@/lib/operation-result";
import * as React from "react";
import {
  Box,
  Check,
  Download,
  ExternalLink,
  FileCode2,
  Play,
  Plus,
  RefreshCw,
  Search,
  X,
} from "lucide-react";

import { Badge, BrandLogo, Button, Switch } from "@/components/ui";
import { cn, postToHost, useAppStore } from "@/lib";

import { useSkillActions, useSkills } from "../hooks/usePlugins";
import { CreateSkillDialog } from "./CreateSkillDialog";

export function SkillsTab() {
  const { data, isError, refetch } = useSkills();
  const {
    createSkillMutation,
    installSkillMutation,
    reloadSkillsMutation,
    toggleSkillMutation,
  } = useSkillActions();

  const canInstallEndorsed = useOperationAvailable("plugins.skills.install");

  const [searchQuery, setSearchQuery] = React.useState("");
  const [scopeFilter, setScopeFilter] = React.useState<
    "all" | "project" | "global"
  >("all");
  const [createDialogOpen, setCreateDialogOpen] = React.useState(false);

  const skills = data?.skills ?? [];
  const endorsed = data?.endorsed ?? [];
  const obsidianEndorsed = endorsed.filter(
    (item) => item.category === "Obsidian Connectors",
  );
  const obsidianInstalledCount = obsidianEndorsed.filter(
    (item) => item.installed,
  ).length;
  const q = searchQuery.trim().toLowerCase();

  const filteredSkills = skills.filter((skill) => {
    if (scopeFilter !== "all" && skill.scope !== scopeFilter) return false;
    if (!q) return true;
    return (
      skill.name.toLowerCase().includes(q) ||
      skill.description.toLowerCase().includes(q) ||
      (skill.category ?? "").toLowerCase().includes(q)
    );
  });

  const handleOpenSkillFile = (path: string) => {
    postToHost({
      type: "rayucode.editor.openFile",
      path,
    });
  };

  const handleUseSkillInChat = (skillName: string) => {
    const store = useAppStore.getState();
    store.queueComposerInjection({
      id: `skill_${skillName}_${Date.now()}`,
      prompt: `/${skillName} `,
      mode: "replace",
      autoSubmit: false,
      sourceLabel: `Skill /${skillName}`,
    });
    if (store.activeSessionId) {
      store.setActiveRoute("workspace");
    } else {
      store.openNewChatDraft();
    }
    store.requestComposerFocus();
  };

  return (
    <div data-testid="skills-tab" className="flex flex-col gap-6">
      {isError && (
        <div role="alert" className="flex items-center gap-2 p-3 text-xs text-muted-ink">
          {data ? "Showing last known skills." : "Could not load skills from the engine."}
          <Button type="button" variant="ghost" size="xs" onClick={() => void refetch()}>Retry</Button>
        </div>
      )}
      {/* Header */}
      <header className="flex flex-col gap-3.5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="m-0 text-xl font-semibold tracking-tight text-ink">
              Skills (SKILL.md)
            </h1>
            <p className="mt-0.5 text-xs text-muted-ink">
              Reusable instructions discovered from project{" "}
              <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
                .agents/skills/
              </code>{" "}
              and global{" "}
              <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
                ~/.rayu/skills/
              </code>
              .
            </p>
          </div>

          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="default"
              size="sm"
              disabled={reloadSkillsMutation.isPending}
              data-testid="reload-skills-btn"
              onClick={() => reloadSkillsMutation.mutate()}
            >
              <RefreshCw
                className={cn(
                  "size-3.5",
                  reloadSkillsMutation.isPending && "animate-spin",
                )}
                aria-hidden="true"
              />
              <span>Reload Skills</span>
            </Button>

            <Button
              type="button"
              variant="primary"
              size="sm"
              data-testid="open-create-skill-dialog-btn"
              onClick={() => setCreateDialogOpen(true)}
            >
              <Plus className="size-3.5" aria-hidden="true" />
              <span>Create Skill</span>
            </Button>
          </div>
        </div>

        {/* Search & Scope Filter */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <label className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg border border-hairline bg-inset px-3 focus-within:border-premium-hi @min-[480px]/plugins-stage:min-w-[220px]">
            <Search
              className="size-3.5 shrink-0 text-muted-ink"
              aria-hidden="true"
            />
            <input
              data-testid="skills-search-input"
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search installed skills by name or description..."
              aria-label="Search skills"
              className="w-full bg-transparent text-xs text-ink placeholder:text-muted-ink focus:outline-none"
            />
            {searchQuery && (
              <button
                type="button"
                aria-label="Clear skills search"
                onClick={() => setSearchQuery("")}
                className="cursor-pointer text-muted-ink hover:text-ink"
              >
                <X className="size-3.5" aria-hidden="true" />
              </button>
            )}
          </label>

          <div className="flex max-w-full flex-wrap items-center rounded-lg border border-hairline bg-pane p-0.5 text-xs">
            {(["all", "project", "global"] as const).map((sc) => (
              <button
                key={sc}
                type="button"
                data-testid={`skills-scope-${sc}`}
                onClick={() => setScopeFilter(sc)}
                className={cn(
                  "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors",
                  scopeFilter === sc
                    ? "bg-active text-ink shadow-bevel-surface"
                    : "text-muted-ink hover:text-ink",
                )}
              >
                {sc}
              </button>
            ))}
          </div>
        </div>
      </header>

      {/* Installed Skills List */}
      <section aria-label="Installed skills">
        <div className="mb-3 flex items-center justify-between gap-2">
          <h2 className="m-0 text-sm font-semibold tracking-tight text-ink">
            Installed Skills ({filteredSkills.length})
          </h2>
        </div>

        <div
          data-testid="installed-skills-list"
          className="rayu-card-bevel divide-y divide-hairline overflow-hidden rounded-[14px] border border-premium bg-pane"
        >
          {filteredSkills.length === 0 ? (
            <div className="px-4 py-6 text-center text-xs text-muted-ink">
              No skills match the current filter.
            </div>
          ) : (
            filteredSkills.map((skill) => (
              <div
                key={skill.name}
                data-testid={`skill-row-${skill.name}`}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3.5 text-xs"
              >
                <div className="flex min-w-0 flex-1 items-start gap-3">
                  <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-lg border border-hairline bg-inset text-brand-text">
                    <Box className="size-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-semibold text-ink">
                        {skill.name}
                      </span>
                      <code className="rounded bg-inset px-1.5 py-0.5 font-mono text-[11px] text-brand-text">
                        /{skill.name}
                      </code>
                      <Badge variant="outline" className="capitalize">
                        {skill.scope}
                      </Badge>
                      {skill.allowedTools && skill.allowedTools.length > 0 && (
                        <Badge
                          variant="secondary"
                          className="font-mono text-[10px]"
                        >
                          {skill.allowedTools.length} allowed tools
                        </Badge>
                      )}
                      {typeof skill.tokens === "number" && skill.tokens > 0 && (
                        <Badge
                          variant="outline"
                          className="font-mono text-[10px] text-muted-ink tabular-nums"
                        >
                          ~{skill.tokens} tok
                        </Badge>
                      )}
                      {skill.activeInSession && (
                        <Badge variant="brand">Active in session</Badge>
                      )}
                      {skill.enabled === false && (
                        <Badge variant="outline" className="text-muted-ink">
                          Disabled
                        </Badge>
                      )}
                    </div>
                    <p className="mt-1 truncate text-xs text-muted-ink">
                      {skill.description}
                    </p>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <Switch
                    checked={skill.enabled !== false}
                    disabled={toggleSkillMutation.isPending}
                    aria-label={`Enable skill ${skill.name}`}
                    data-testid={`skill-toggle-${skill.name}`}
                    onCheckedChange={(checked) => {
                      toggleSkillMutation.mutate({
                        name: skill.name,
                        enabled: checked,
                      });
                    }}
                  />

                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    data-testid={`run-skill-btn-${skill.name}`}
                    disabled={skill.enabled === false}
                    title={`Insert /${skill.name} into the chat composer`}
                    onClick={() => handleUseSkillInChat(skill.name)}
                  >
                    <Play className="size-3" aria-hidden="true" />
                    <span>Use in Chat</span>
                  </Button>

                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    data-testid={`open-skill-md-btn-${skill.name}`}
                    onClick={() => handleOpenSkillFile(skill.path)}
                  >
                    <FileCode2 className="size-3" aria-hidden="true" />
                    <span>Open SKILL.md</span>
                  </Button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Obsidian Connectors Featured Skill Pack */}
      {obsidianEndorsed.length > 0 && (
        <section
          aria-label="Obsidian Connectors"
          data-testid="obsidian-connectors-card"
          className="rayu-card-bevel flex flex-wrap items-center justify-between gap-4 rounded-[14px] border border-premium bg-pane p-4"
        >
          <div className="flex min-w-0 flex-1 items-start gap-3.5">
            <BrandLogo name="Obsidian" size="md" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="m-0 text-sm font-semibold tracking-tight text-ink">
                  Obsidian Connectors
                </h2>
                <Badge
                  variant={
                    obsidianInstalledCount === obsidianEndorsed.length
                      ? "brand"
                      : "outline"
                  }
                  className="font-mono text-[10px] tabular-nums"
                >
                  {obsidianInstalledCount}/{obsidianEndorsed.length} installed
                </Badge>
              </div>
              <p className="mt-1 text-xs leading-relaxed text-muted-ink">
                Official Agent Skills from{" "}
                <code className="rounded bg-inset px-1 py-0.5 font-mono text-[11px] text-body">
                  obsidianmd/obsidian-skills
                </code>{" "}
                for Markdown, Bases, Canvas, Obsidian CLI, Headless Sync,
                Defuddle, and Knap.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() =>
                postToHost({
                  type: "rayucode.editor.openExternal",
                  url: "https://obsidian.md/help/connectors",
                })
              }
            >
              <ExternalLink className="size-3" aria-hidden="true" />
              <span>Docs</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              size="xs"
              data-testid="install-obsidian-connectors-btn"
              disabled={!canInstallEndorsed || installSkillMutation.isPending}
              onClick={() =>
                installSkillMutation.mutate({
                  name: "obsidian",
                  scope: "global",
                })
              }
            >
              <Download className="size-3" aria-hidden="true" />
              <span>
                {installSkillMutation.isPending
                  ? "Installing..."
                  : obsidianInstalledCount === obsidianEndorsed.length
                    ? "Update All 7 Skills"
                    : "Install All 7 Skills"}
              </span>
            </Button>
          </div>
        </section>
      )}

      {/* Endorsed Skills Catalog (only shown when returned by engine) */}
      {endorsed.length > 0 && (
        <section aria-label="Endorsed skills catalog">
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="m-0 text-sm font-semibold tracking-tight text-ink">
                Endorsed Skills Catalog
              </h2>
              <p className="mt-0.5 text-xs text-muted-ink">
                Curated workflow templates synced with your workspace skill
                registry.
              </p>
            </div>
          </div>

          <div
            data-testid="endorsed-skills-list"
            className="grid grid-cols-1 gap-3 @min-[520px]/plugins-stage:grid-cols-2 @min-[760px]/plugins-stage:grid-cols-3"
          >
            {endorsed.map((item) => (
              <div
                key={item.name}
                data-testid={`endorsed-skill-${item.name}`}
                className="rayu-card-bevel flex flex-col justify-between gap-3 rounded-xl border border-premium bg-pane p-4 text-xs"
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <code className="font-mono text-xs font-semibold text-ink">
                      /{item.name}
                    </code>
                    {item.category && (
                      <Badge variant="outline" className="text-[10px]">
                        {item.category}
                      </Badge>
                    )}
                  </div>
                  <p className="mt-2 text-xs leading-relaxed text-muted-ink">
                    {item.description}
                  </p>
                </div>

                <div className="flex items-center justify-end border-t border-hairline pt-2.5">
                  {item.installed ? (
                    <Badge variant="brand">
                      <Check className="size-3" aria-hidden="true" />
                      <span>Installed</span>
                    </Badge>
                  ) : (
                    <Button
                      type="button"
                      variant="default"
                      size="xs"
                      data-testid={`install-endorsed-skill-${item.name}`}
                      disabled={!canInstallEndorsed || installSkillMutation.isPending}
                      onClick={() => installSkillMutation.mutate(item)}
                    >
                      <Plus className="size-3" aria-hidden="true" />
                      <span>Install</span>
                    </Button>
                  )}
                </div>
              </div>
            ))}
          </div>
        </section>
      )}

      <CreateSkillDialog
        open={createDialogOpen}
        onOpenChange={setCreateDialogOpen}
        isSaving={createSkillMutation.isPending}
        onCreate={async (params) => createSkillMutation.mutateAsync(params)}
      />
    </div>
  );
}
