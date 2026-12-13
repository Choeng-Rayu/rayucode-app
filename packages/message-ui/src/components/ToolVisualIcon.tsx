import {
  BookOpen,
  Box,
  Brain,
  Calendar,
  Clock,
  Code2,
  FileDiff,
  FileSearch,
  FileText,
  Folder,
  Globe,
  Image as ImageIcon,
  Layers,
  LayoutPanelLeft,
  ListTodo,
  Mail,
  MessageSquare,
  Monitor,
  Network,
  Plug,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";

import { cn } from "../helpers/cn";
import type { ToolVisualIconKind } from "../helpers/tool-visuals";

export interface ToolVisualIconProps {
  kind: ToolVisualIconKind;
  className?: string;
}

export function ToolVisualIcon({ kind, className }: ToolVisualIconProps) {
  const cls = cn("size-3.5 shrink-0", className);
  switch (kind) {
    case "diff":
      return <FileDiff className={cls} aria-hidden="true" />;
    case "read":
      return <BookOpen className={cls} aria-hidden="true" />;
    case "search":
      return <Search className={cls} aria-hidden="true" />;
    case "session-search":
      return <FileSearch className={cls} aria-hidden="true" />;
    case "folder":
      return <Folder className={cls} aria-hidden="true" />;
    case "terminal":
      return <Terminal className={cls} aria-hidden="true" />;
    case "layers":
      return <Layers className={cls} aria-hidden="true" />;
    case "globe":
      return <Globe className={cls} aria-hidden="true" />;
    case "monitor":
      return <Monitor className={cls} aria-hidden="true" />;
    case "todo":
      return <ListTodo className={cls} aria-hidden="true" />;
    case "memory":
      return <Brain className={cls} aria-hidden="true" />;
    case "panel":
      return <LayoutPanelLeft className={cls} aria-hidden="true" />;
    case "message":
      return <MessageSquare className={cls} aria-hidden="true" />;
    case "mail":
      return <Mail className={cls} aria-hidden="true" />;
    case "calendar":
      return <Calendar className={cls} aria-hidden="true" />;
    case "clock":
      return <Clock className={cls} aria-hidden="true" />;
    case "swarm":
      return <Network className={cls} aria-hidden="true" />;
    case "code":
      return <Code2 className={cls} aria-hidden="true" />;
    case "mcp":
      return <Plug className={cls} aria-hidden="true" />;
    case "docs":
      return <FileText className={cls} aria-hidden="true" />;
    case "skill":
      return <Box className={cls} aria-hidden="true" />;
    case "wrench":
      return <Wrench className={cls} aria-hidden="true" />;
    case "image":
      return <ImageIcon className={cls} aria-hidden="true" />;
    case "sparkles":
    default:
      return <Sparkles className={cls} aria-hidden="true" />;
  }
}
