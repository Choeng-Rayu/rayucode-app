import type { WorkspaceMention } from "../../electron/shared/composer-context.js"

export const MAX_ATTACHED_IMAGES = 10
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_DROPPED_FILES = 10

export const WORKSPACE_MENTION_DRAG_TYPE = "application/x-rayu-workspace-mention"

const IMAGE_TYPES = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  webp: "image/webp",
  gif: "image/gif",
} as const

type ImageMediaType = typeof IMAGE_TYPES[keyof typeof IMAGE_TYPES]
const supportedTypes = new Set<string>(Object.values(IMAGE_TYPES))

export function inferImageMediaType(file: File): ImageMediaType | null {
  const type = file.type.toLowerCase().trim()
  if (type === "image/jpg") return "image/jpeg"
  if (supportedTypes.has(type)) return type as ImageMediaType
  const extension = file.name.split(".").pop()?.toLowerCase()
  return extension && Object.hasOwn(IMAGE_TYPES, extension)
    ? IMAGE_TYPES[extension as keyof typeof IMAGE_TYPES]
    : null
}

export function readFileDataUrl(file: File): Promise<string | null> {
  if (file.size > MAX_ATTACHMENT_BYTES) return Promise.resolve(null)
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : null)
    reader.onerror = reader.onabort = () => resolve(null)
    reader.readAsDataURL(file)
  })
}

export async function readComposerImage(file: File) {
  const mediaType = inferImageMediaType(file)
  if (!mediaType) return null
  const url = await readFileDataUrl(file)
  const base64 = url?.match(/^data:[^,]*;base64,(.+)$/s)?.[1]
  if (!base64) return null
  return {
    name: file.name || `image-${Date.now()}.${mediaType.split("/")[1]}`,
    mediaType,
    data: `data:${mediaType};base64,${base64}`,
    sizeBytes: file.size,
  }
}

const URI_LIST_TYPES = ["text/uri-list", "application/vnd.code.uri-list"]
const VS_CODE_PATH_TYPES = ["codefiles", "resourceurls"]
const ACCEPTED_URI_DRAG_TYPES = [
  ...URI_LIST_TYPES,
  ...VS_CODE_PATH_TYPES,
  WORKSPACE_MENTION_DRAG_TYPE,
]

function toLocalFileUri(workspaceRoot: string, relativePath: string): string {
  const cleanRoot = workspaceRoot.replace(/\\/g, "/").replace(/\/+$/, "")
  const cleanRel = relativePath.replace(/\\/g, "/").replace(/^\/+/, "")
  const joined = cleanRel ? `${cleanRoot}/${cleanRel}` : cleanRoot
  // Windows UNC path (`\\server\share\...` -> `//server/share/...`) maps to
  // `file://server/share/...`, not 4-slash `file:////server/share/...`.
  if (joined.startsWith("//")) {
    const uncParts = joined.slice(2).split("/")
    const host = uncParts[0] ?? ""
    const rest = uncParts
      .slice(1)
      .map((segment) => encodeURIComponent(segment))
      .join("/")
    return `file://${host}/${rest}`
  }
  const encoded = joined
    .split("/")
    .map((segment, index) => (index === 0 && /^[a-zA-Z]:$/.test(segment) ? segment : encodeURIComponent(segment)))
    .join("/")
  return encoded.startsWith("/") ? `file://${encoded}` : `file:///${encoded}`
}

export function setWorkspaceMentionDragData(
  dataTransfer: DataTransfer,
  mention: WorkspaceMention,
  workspaceRoot?: string | null,
): void {
  const normalizedPath = mention.path.replace(/\\/g, "/").replace(/^\/+/, "")
  const payload: WorkspaceMention = {
    path: normalizedPath,
    name: mention.name || normalizedPath.split("/").pop() || normalizedPath,
    isDirectory: Boolean(mention.isDirectory),
  }
  dataTransfer.effectAllowed = "copy"
  dataTransfer.setData(WORKSPACE_MENTION_DRAG_TYPE, JSON.stringify([payload]))
  if (workspaceRoot?.trim()) {
    dataTransfer.setData("text/uri-list", toLocalFileUri(workspaceRoot.trim(), normalizedPath))
  }
  dataTransfer.setData("text/plain", normalizedPath)
}

export function droppedWorkspaceMentions(data: DataTransfer): WorkspaceMention[] {
  const raw = data.getData?.(WORKSPACE_MENTION_DRAG_TYPE)
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    const items = Array.isArray(parsed) ? parsed : [parsed]
    const mentions: WorkspaceMention[] = []
    for (const item of items) {
      if (!item || typeof item !== "object") continue
      const record = item as Record<string, unknown>
      if (typeof record.path !== "string" || !record.path.trim()) continue
      const cleanPath = record.path.trim()
      const name = typeof record.name === "string" && record.name.trim()
        ? record.name.trim()
        : cleanPath.split(/[\\/]/).pop() ?? cleanPath
      mentions.push({
        path: cleanPath,
        name,
        isDirectory: Boolean(record.isDirectory),
      })
    }
    return mentions
  } catch {
    return []
  }
}

export function droppedFileUris(data: DataTransfer): string[] {
  const entries = new Set<string>()
  for (const type of URI_LIST_TYPES) {
    const raw = data.getData?.(type) ?? ""
    for (const line of raw.split(/\r?\n/)) {
      const uri = line.trim()
      if (!uri || uri.startsWith("#")) continue
      if (/^file:/i.test(uri)) entries.add(uri)
    }
  }
  // VS Code Explorer supplies paths or serialized URIs in these native formats.
  for (const type of VS_CODE_PATH_TYPES) {
    try {
      const payload: unknown = JSON.parse((data.getData?.(type) ?? "") || "[]")
      if (!Array.isArray(payload)) continue
      for (const entry of payload) {
        if (typeof entry === "string" && entry.trim()) entries.add(entry.trim())
      }
    } catch {
      // Ignore unrelated or malformed drag formats.
    }
  }
  return [...entries]
}

/**
 * Separate dropped OS directory entries from readable File blobs when the
 * browser exposes `DataTransferItem.webkitGetAsEntry()`.
 */
export function partitionDroppedFiles(data: DataTransfer): {
  files: File[]
  directoryFiles: File[]
  directoryNames: Set<string>
} {
  const items = data.items ? Array.from(data.items) : []
  const fileItems = items.filter((item) => item.kind === "file")
  if (fileItems.length === 0) {
    return {
      files: Array.from(data.files ?? []),
      directoryFiles: [],
      directoryNames: new Set(),
    }
  }

  const files: File[] = []
  const directoryFiles: File[] = []
  const directoryNames = new Set<string>()
  for (const item of fileItems) {
    const entry = typeof item.webkitGetAsEntry === "function" ? item.webkitGetAsEntry() : null
    const file = typeof item.getAsFile === "function" ? item.getAsFile() : null
    if (entry?.isDirectory) {
      if (entry.name) directoryNames.add(entry.name)
      if (file) {
        if (file.name) directoryNames.add(file.name)
        directoryFiles.push(file)
      }
      continue
    }
    if (file) {
      files.push(file)
    }
  }
  if (files.length === 0 && directoryFiles.length === 0 && data.files?.length) {
    return {
      files: Array.from(data.files),
      directoryFiles: [],
      directoryNames,
    }
  }
  return { files, directoryFiles, directoryNames }
}

type DropEvent = {
  type: string
  dataTransfer: DataTransfer
  preventDefault(): void
  stopPropagation(): void
}

export function handleComposerDrag(
  event: DropEvent,
  depth: { current: number },
  setDragging: (dragging: boolean) => void,
  onDrop: (data: DataTransfer) => void,
  acceptUris = false,
): void {
  const { dataTransfer, type } = event
  const accepts = dataTransfer.types?.some((value) => value === "Files" ||
    (acceptUris && ACCEPTED_URI_DRAG_TYPES.includes(value.toLowerCase())))
  if (type === "drop") {
    depth.current = 0
    setDragging(false)
    if (!accepts && !dataTransfer.files?.length) return
    event.preventDefault()
    event.stopPropagation()
    onDrop(dataTransfer)
  } else if (accepts && type === "dragenter") {
    event.preventDefault()
    event.stopPropagation()
    depth.current++
    setDragging(true)
  } else if (accepts && type === "dragover") {
    event.preventDefault()
    // VS Code's webview window forwards unhandled drags back to the workbench.
    event.stopPropagation()
    dataTransfer.dropEffect = "copy"
  } else if (accepts && type === "dragleave") {
    depth.current = Math.max(0, depth.current - 1)
    if (depth.current === 0) setDragging(false)
  }
}
