export type CustomizeTab = "plugins" | "skills" | "memory"

export type PluginCategory = "featured" | "popular" | "noteworthy" | "business"

export interface PluginCatalogItem {
  id: string
  name: string
  description: string
  category: PluginCategory
  heroDescription?: string
  installed: boolean
  infoOnly?: boolean
  infoToast?: string
  searchKeywords: string
  mcpServerId?: string
  sourcePath?: string
  scope?: "global" | "workspace"
  transport?: "stdio" | "url"
  type?: string
  command?: string
  args?: string[]
  url?: string
  headers?: Record<string, string>
  headerKeys?: string[]
  envKeys?: string[]
  timeout?: number
  revision?: string
  isCustomMcp?: boolean
  liveConnected?: boolean
  liveStatus?: "connected" | "disconnected" | "disabled"
  liveToolCount?: number
  liveError?: string | null
}

export interface SkillItem {
  id: string
  name: string
  scope: string
  tokens: string
  description: string
  enabled: boolean
}

export interface EndorsedSkillItem {
  name: string
  description: string
  category: string
  source: string
  install?: string
  installed: boolean
}

export interface MemoryFileItem {
  id: string
  path: string
  filePath?: string
  scope?: "project" | "global"
  tokens: string
  updatedAt: string
  preview: string
}

export interface MemoryGraphItem {
  id: string
  scope: string
  category: string
  content: string
  tags: string[]
  confidence?: number
  updatedAt: string
  tokens: string
}

export interface PluginsState {
  featuredId: string
  plugins: PluginCatalogItem[]
  skills: SkillItem[]
  endorsedSkills?: EndorsedSkillItem[]
  memories: MemoryFileItem[]
  memoryGraph?: MemoryGraphItem[]
  memoryEnabled?: boolean
  memoryJevProvider?: boolean
  mcpConfigErrors?: Array<{
    filePath: string
    scope: "global" | "workspace"
    message: string
  }>
  revisions?: Record<string, string>
  lastWriteStatus?: {
    diskSaved: boolean
    daemonReloaded: boolean
    reloadError?: string
  }
}
