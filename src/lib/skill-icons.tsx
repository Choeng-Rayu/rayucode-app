import {
  Activity,
  BookOpen,
  Bug,
  ClipboardList,
  Code2,
  Database,
  FileSpreadsheet,
  Film,
  FlaskConical,
  Gauge,
  GitBranch,
  Globe,
  type LucideIcon,
  Palette,
  Presentation,
  Rocket,
  ShieldCheck,
  Smartphone,
  Sparkles,
  Terminal,
  Users,
} from "lucide-react"

import { cn } from "@/lib/utils"

export interface ResolvedSkillIcon {
  Icon: LucideIcon
  category: string
  badgeClass: string
  iconClass: string
}

interface SkillIconRule {
  category: string
  pattern: RegExp
  Icon: LucideIcon
  badgeClass: string
  iconClass: string
}

const SKILL_ICON_RULES: ReadonlyArray<SkillIconRule> = [
  {
    category: "obsidian",
    pattern:
      /\b(obsidian|vault|second[- ]?brain|json[- ]?canvas|obsidian[- ]?bases|defuddle|knap|wikilinks)\b/i,
    Icon: BookOpen,
    badgeClass: "bg-info-soft text-info",
    iconClass: "text-info",
  },
  {
    category: "git",
    pattern:
      /\b(git|branch|commit|merge|pr|pull[- ]?request|rebase|changelog|versioning|release[- ]?tag)\b/i,
    Icon: GitBranch,
    badgeClass: "bg-brand-soft text-brand-text",
    iconClass: "text-brand-text",
  },
  {
    category: "debug",
    pattern:
      /\b(debug|bug|error|crash|fix|troubleshoot|diagnos|stack[- ]?trace|memory[- ]?leak|recovery)\b/i,
    Icon: Bug,
    badgeClass: "bg-danger-soft text-danger",
    iconClass: "text-danger",
  },
  {
    category: "security",
    pattern:
      /\b(security|harden|auth|owasp|cookie|privacy|gdpr|ccpa|secret|vulnerabilit|permission)\b/i,
    Icon: ShieldCheck,
    badgeClass: "bg-warn-soft text-warn",
    iconClass: "text-warn",
  },
  {
    category: "test",
    pattern:
      /\b(test|tdd|qa|coverage|mock|assert|unit[- ]?test|widget[- ]?test|integration[- ]?test|checks)\b/i,
    Icon: FlaskConical,
    badgeClass: "bg-info-soft text-info",
    iconClass: "text-info",
  },
  {
    category: "performance",
    pattern: /\b(perf|performance|optimiz|lcp|profil|benchmark|speed|fast|cwv)\b/i,
    Icon: Gauge,
    badgeClass: "bg-warn-soft text-warn",
    iconClass: "text-warn",
  },
  {
    category: "deploy",
    pattern: /\b(ci[-/]?cd|deploy|ship|launch|pipeline|publish|rollout|github[- ]?action)\b/i,
    Icon: Rocket,
    badgeClass: "bg-brand-soft text-brand-text",
    iconClass: "text-brand-text",
  },
  {
    category: "design",
    pattern:
      /\b(design|ui|ux|a11y|accessib|wcag|css|frontend|theme|token|layout|responsive|style)\b/i,
    Icon: Palette,
    badgeClass: "bg-brand-soft text-brand-text",
    iconClass: "text-brand-text",
  },
  {
    category: "media",
    pattern:
      /\b(video|motion|animat|hyperframes|audio|sound|image|film|media|lut|keyframe|caption)\b/i,
    Icon: Film,
    badgeClass: "bg-warn-soft text-warn",
    iconClass: "text-warn",
  },
  {
    category: "slides",
    pattern: /\b(slide|presentation|pptx|powerpoint|deck)\b/i,
    Icon: Presentation,
    badgeClass: "bg-office-ppt-soft text-office-ppt",
    iconClass: "text-office-ppt",
  },
  {
    category: "spreadsheet",
    pattern: /\b(excel|spreadsheet|xlsx|csv|workbook)\b/i,
    Icon: FileSpreadsheet,
    badgeClass: "bg-office-excel-soft text-office-excel",
    iconClass: "text-office-excel",
  },
  {
    category: "mobile",
    pattern: /\b(android|flutter|ios|mobile|compose|avd|adb|device[- ]?hub)\b/i,
    Icon: Smartphone,
    badgeClass: "bg-brand-soft text-brand-text",
    iconClass: "text-brand-text",
  },
  {
    category: "database",
    pattern: /\b(db|database|sql|postgres|sqlite|schema|migration|query|prisma)\b/i,
    Icon: Database,
    badgeClass: "bg-info-soft text-info",
    iconClass: "text-info",
  },
  {
    category: "browser",
    pattern:
      /\b(browser|chrome|devtools|web|extension|api|http|rest|graphql|maps|endpoint|live[- ]?api)\b/i,
    Icon: Globe,
    badgeClass: "bg-info-soft text-info",
    iconClass: "text-info",
  },
  {
    category: "swarm",
    pattern:
      /\b(swarm|subagent|multi[- ]?agent|teamwork|coordinator|workflow|orchestrat|agent[- ]?sdk)\b/i,
    Icon: Users,
    badgeClass: "bg-brand-soft text-brand-text",
    iconClass: "text-brand-text",
  },
  {
    category: "plan",
    pattern:
      /\b(plan|spec|prd|interview|grill|refine|idea|constraint|doubt|breakdown|task|roadmap)\b/i,
    Icon: ClipboardList,
    badgeClass: "bg-info-soft text-info",
    iconClass: "text-info",
  },
  {
    category: "observability",
    pattern: /\b(observab|log|metric|trace|telemetry|monitor|alert)\b/i,
    Icon: Activity,
    badgeClass: "bg-info-soft text-info",
    iconClass: "text-info",
  },
  {
    category: "docs",
    pattern: /\b(doc|documentation|adr|guide|readme|markdown|comment|source[- ]?driven)\b/i,
    Icon: BookOpen,
    badgeClass: "bg-info-soft text-info",
    iconClass: "text-info",
  },
  {
    category: "cli",
    pattern: /\b(cli|terminal|shell|bash|command[- ]?line|script)\b/i,
    Icon: Terminal,
    badgeClass: "bg-inset text-body",
    iconClass: "text-body",
  },
  {
    category: "code",
    pattern:
      /\b(code|review|refactor|simplif|rust|dart|typescript|javascript|ffi|pattern|json|sdk)\b/i,
    Icon: Code2,
    badgeClass: "bg-inset text-ink",
    iconClass: "text-ink",
  },
]

const FALLBACK_SKILL_ICON: ResolvedSkillIcon = {
  Icon: Sparkles,
  category: "general",
  badgeClass: "bg-brand-soft text-brand-text",
  iconClass: "text-brand-text",
}

/**
 * Resolves a meaningful Lucide icon and DESIGN.md semantic token palette
 * from a skill's name and description (prioritizing name keywords first).
 */
export function resolveSkillIcon(
  name: string,
  description = ""
): ResolvedSkillIcon {
  const cleanName = name.trim()
  if (cleanName) {
    for (const rule of SKILL_ICON_RULES) {
      if (rule.pattern.test(cleanName)) {
        return {
          Icon: rule.Icon,
          category: rule.category,
          badgeClass: rule.badgeClass,
          iconClass: rule.iconClass,
        }
      }
    }
  }
  const cleanDesc = description.trim()
  if (cleanDesc) {
    for (const rule of SKILL_ICON_RULES) {
      if (rule.pattern.test(cleanDesc)) {
        return {
          Icon: rule.Icon,
          category: rule.category,
          badgeClass: rule.badgeClass,
          iconClass: rule.iconClass,
        }
      }
    }
  }
  return FALLBACK_SKILL_ICON
}

export function SkillIconBadge({
  name,
  description,
  enabled = true,
  size = "md",
  className,
}: {
  name: string
  description?: string
  enabled?: boolean
  size?: "sm" | "md"
  className?: string
}) {
  const { Icon, category, badgeClass } = resolveSkillIcon(name, description)
  const boxCls =
    size === "sm"
      ? "size-5 rounded-md"
      : "size-10 rounded-[10px] border border-premium"
  const iconCls = size === "sm" ? "size-3" : "size-4"

  return (
    <span
      aria-hidden="true"
      data-skill-icon-category={category}
      className={cn(
        "grid shrink-0 place-items-center",
        boxCls,
        enabled ? badgeClass : "bg-inset text-muted-ink",
        className
      )}
    >
      <Icon className={iconCls} strokeWidth={1.75} aria-hidden="true" />
    </span>
  )
}
