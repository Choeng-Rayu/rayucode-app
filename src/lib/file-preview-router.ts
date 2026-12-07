import {
  ALL_RECOGNIZED_FILE_EXTS,
  classifyFilePreviewCategory,
  extractPlainTextFileSegments,
  isLocalFileLinkUrl,
  isRecognizedFilePath,
  parseFileReference,
  type FilePreviewCategory,
  type ParsedFileReference,
  type PlainTextSegment,
} from "@rayu-dev/rayucode-message-ui/helpers"

import { useAppStore } from "./app-store"

export {
  ALL_RECOGNIZED_FILE_EXTS,
  classifyFilePreviewCategory,
  extractPlainTextFileSegments,
  isLocalFileLinkUrl,
  isRecognizedFilePath,
  parseFileReference,
  type FilePreviewCategory,
  type ParsedFileReference,
  type PlainTextSegment,
}

export function openFileInPreview(
  rawTarget: string,
  pillLabelOverride?: string
): FilePreviewCategory {
  const parsed = parseFileReference(rawTarget)
  const category = classifyFilePreviewCategory(rawTarget)
  const store = useAppStore.getState()
  const pill = pillLabelOverride?.trim() || parsed.basename || parsed.cleanPath

  switch (category) {
    case "folder":
      store.openRightTab("files", parsed.cleanPath)
      return category
    case "excel":
      store.openExcelFile(parsed.cleanPath, pill)
      return category
    case "word":
      store.openWordFile(parsed.cleanPath, pill)
      return category
    case "slide":
      store.openSlideFile(parsed.cleanPath, pill)
      return category
    case "video":
      store.openVideoFile(parsed.cleanPath, pill)
      return category
    case "audio":
      store.openAudioFile(parsed.cleanPath, pill)
      return category
    case "image":
      store.openImageFile(parsed.cleanPath, pill)
      return category
    case "pdf":
      store.openPdfFile(parsed.cleanPath, pill)
      return category
    case "data":
      store.openDataFile(parsed.cleanPath, pill)
      return category
    case "notebook":
      store.openNotebookFile(parsed.cleanPath, pill)
      return category
    case "markdown":
      store.openMarkdownFile(parsed.cleanPath, pill)
      return category
    case "diagram":
      store.openDocPreview("diagram", pill)
      return category
    case "code":
    default:
      store.openCodeFile(parsed.cleanPath, parsed.line)
      return category
  }
}
