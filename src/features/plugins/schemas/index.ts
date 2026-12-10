import { z } from "zod"

export const customizeTabSchema = z.enum(["plugins", "skills", "memory"])

export const pluginCategorySchema = z.enum([
  "featured",
  "popular",
  "noteworthy",
  "business",
])

export const pluginCatalogItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  category: pluginCategorySchema,
  heroDescription: z.string().optional(),
  installed: z.boolean(),
  infoOnly: z.boolean().optional(),
  infoToast: z.string().optional(),
  searchKeywords: z.string(),
  mcpServerId: z.string().optional(),
  sourcePath: z.string().optional(),
  scope: z.enum(["global", "workspace"]).optional(),
  transport: z.enum(["stdio", "url"]).optional(),
  type: z.string().optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  url: z.string().optional(),
  headers: z.record(z.string(), z.string()).optional(),
  headerKeys: z.array(z.string()).optional(),
  envKeys: z.array(z.string()).optional(),
  timeout: z.number().optional(),
  revision: z.string().optional(),
  isCustomMcp: z.boolean().optional(),
  liveConnected: z.boolean().optional(),
  liveStatus: z.enum(["connected", "disconnected", "disabled"]).optional(),
  liveToolCount: z.number().int().nonnegative().optional(),
  liveError: z.string().nullable().optional(),
})

export const skillItemSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1),
  scope: z.string().min(1),
  tokens: z.string().min(1),
  description: z.string().min(1),
  enabled: z.boolean(),
})

export const endorsedSkillItemSchema = z.object({
  name: z.string().min(1),
  description: z.string().min(1),
  category: z.string().min(1),
  source: z.string().min(1),
  install: z.string().optional(),
  installed: z.boolean(),
})

export const memoryFileItemSchema = z.object({
  id: z.string().min(1),
  path: z.string().min(1),
  filePath: z.string().optional(),
  scope: z.enum(["project", "global"]).optional(),
  tokens: z.string().min(1),
  updatedAt: z.string().min(1),
  preview: z.string(),
})

export const memoryGraphItemSchema = z.object({
  id: z.string().min(1),
  scope: z.string().min(1),
  category: z.string().min(1),
  content: z.string(),
  tags: z.array(z.string()),
  confidence: z.number().optional(),
  updatedAt: z.string(),
  tokens: z.string(),
})

export const mcpConfigErrorSchema = z.object({
  filePath: z.string().min(1),
  scope: z.enum(["global", "workspace"]),
  message: z.string().min(1),
})

export const pluginsStateSchema = z.object({
  featuredId: z.string().min(1),
  plugins: z.array(pluginCatalogItemSchema),
  skills: z.array(skillItemSchema),
  endorsedSkills: z.array(endorsedSkillItemSchema).optional(),
  memories: z.array(memoryFileItemSchema),
  memoryGraph: z.array(memoryGraphItemSchema).optional(),
  memoryEnabled: z.boolean().optional(),
  memoryJevProvider: z.boolean().optional(),
  mcpConfigErrors: z.array(mcpConfigErrorSchema).optional(),
  revisions: z.record(z.string(), z.string()).optional(),
  lastWriteStatus: z
    .object({
      diskSaved: z.boolean(),
      daemonReloaded: z.boolean(),
      reloadError: z.string().optional(),
    })
    .optional(),
})

export const pluginSearchInputSchema = z.object({
  query: z.string().max(120, "Search query is too long"),
})
