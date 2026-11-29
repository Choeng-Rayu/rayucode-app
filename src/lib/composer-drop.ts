export const MAX_ATTACHED_IMAGES = 10
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
export const MAX_DROPPED_FILES = 10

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

export function droppedFileUris(data: DataTransfer): string[] {
  const entries = new Set<string>()
  for (const type of URI_LIST_TYPES) {
    for (const uri of data.getData(type).split(/\r?\n/)) {
      if (uri.startsWith("file:")) entries.add(uri)
    }
  }
  // VS Code Explorer supplies paths or serialized URIs in these native formats.
  for (const type of VS_CODE_PATH_TYPES) {
    try {
      const payload: unknown = JSON.parse(data.getData(type) || "[]")
      if (!Array.isArray(payload)) continue
      for (const entry of payload) {
        if (typeof entry === "string" && entry) entries.add(entry)
      }
    } catch {
      // Ignore unrelated or malformed drag formats.
    }
  }
  return [...entries]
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
    (acceptUris && [...URI_LIST_TYPES, ...VS_CODE_PATH_TYPES].includes(value.toLowerCase())))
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
