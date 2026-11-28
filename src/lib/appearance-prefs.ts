export type CodeFontChoice = "JetBrains Mono" | "SF Mono" | "Berkeley Mono"
export type FontScaleChoice = "compact" | "default" | "large"

const CODE_FONT_STACKS: Record<CodeFontChoice, string> = {
  "JetBrains Mono": '"JetBrains Mono", "SF Mono", ui-monospace, monospace',
  "SF Mono": '"SF Mono", "JetBrains Mono", ui-monospace, monospace',
  "Berkeley Mono": '"Berkeley Mono", "JetBrains Mono", ui-monospace, monospace',
}

export function applyAppearancePreferences(prefs: {
  codeFont?: string
  fontScale?: string
  reduceMotion?: boolean
}): void {
  if (typeof document === "undefined") return
  const root = document.documentElement

  if (prefs.codeFont && prefs.codeFont in CODE_FONT_STACKS) {
    root.style.setProperty(
      "--font-mono",
      CODE_FONT_STACKS[prefs.codeFont as CodeFontChoice]
    )
  }

  if (
    prefs.fontScale === "compact" ||
    prefs.fontScale === "default" ||
    prefs.fontScale === "large"
  ) {
    if (prefs.fontScale === "default") {
      delete root.dataset.fontScale
    } else {
      root.dataset.fontScale = prefs.fontScale
    }
  }

  if (typeof prefs.reduceMotion === "boolean") {
    if (prefs.reduceMotion) {
      root.dataset.reduceMotion = "true"
    } else {
      delete root.dataset.reduceMotion
    }
  }
}
