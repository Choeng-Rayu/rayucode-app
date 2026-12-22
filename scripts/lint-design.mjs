#!/usr/bin/env node
/**
 * RayuCode Desktop — Single-Source Design Token Linter
 *
 * Enforces DESIGN.md & desktop/src/styles/globals.css rules across src/ (.ts/.tsx):
 *   1. No raw hex colors (#RGB, #RRGGBB, #RRGGBBAA) in TSX/TS components
 *   2. No arbitrary Tailwind hex classes (bg-[#...], text-[#...], border-[#...], etc.)
 *   3. No default shadcn/Tailwind gray palettes (zinc, slate, neutral, stone, gray)
 *   4. No UI emojis in product components (use lucide-react icons or prototype SVG glyphs)
 *   5. No theme-colour classes that globals.css does not define (text-surface, border-line, ...)
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(__dirname, "..");
const srcDir = path.join(desktopDir, "src");
const messageUiSrcDir = path.join(desktopDir, "packages", "message-ui", "src");

const MESSAGE_UI_HOST_IMPORT_REGEX =
  /\b(?:from\s+|import\s*\(|require\s*\()\s*["'](?:node:[a-z0-9_/-]+|fs|fs\/promises|path|path\/posix|path\/win32|child_process|os|crypto|net|tls|stream|http|https|url|util|zlib|buffer|events|worker_threads|vm|dns|dgram|readline|module|process|electron|vscode|shiki)["']/g;

const RULES = [
  {
    id: "no-arbitrary-hex-class",
    regex: /\b(?:bg|text|border|ring|fill|stroke|from|to|via)-\[#[^\]]+\]/g,
    message:
      "Arbitrary Tailwind hex color class is banned. Use a semantic token from src/styles/globals.css.",
  },
  {
    id: "no-raw-hex-literal",
    regex: /(?<![A-Za-z0-9_-])#[0-9a-fA-F]{3,8}\b/g,
    message:
      "Raw hex color literal is banned in src/**/*.{ts,tsx}. Reference a CSS variable or Tailwind semantic token from globals.css.",
  },
  {
    id: "no-default-gray-palette",
    regex: /\b(?:bg|text|border|ring|divide|outline)-(?:zinc|slate|neutral|stone|gray)-(?:50|100|200|300|400|500|600|700|800|900|950)\b/g,
    message:
      "Default Tailwind gray/zinc/slate/neutral/stone classes are banned. Use RayuCode warm tokens (bg-chrome, bg-canvas, bg-pane, bg-raised, text-ink, text-muted-ink, border-hairline, etc.).",
  },
  {
    id: "no-ui-emoji",
    regex: /\p{Extended_Pictographic}/gu,
    message:
      "UI emojis are banned in RayuCode Desktop. Use crisp 1.5px stroke lucide-react icons.",
  },
];

// Tailwind silently drops a class whose colour is not in the theme, so a typo such as
// `text-surface` leaves text in its inherited colour (once: an invisible button label).
const TOKEN_CLASS_REGEX =
  /(?<![\w-])(?:text|bg|border(?:-[trblxyse])?|ring|fill|stroke|divide|outline|decoration|from|to|via)-((?:surface|line|ink|body|faint|canvas|chrome|pane|shell|raised|inset|hairline|brand|danger|warn|info|premium)(?:-[a-z0-9]+)*)(?![\w-])/g;

function readThemeColors(cssFile) {
  const css = fs.readFileSync(cssFile, "utf8");
  return new Set([...css.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (
        entry.name === "styles" ||
        entry.name === "__tests__" ||
        entry.name === "node_modules"
      ) {
        continue;
      }
      walk(full, out);
    } else if (
      /\.(ts|tsx)$/.test(entry.name) &&
      !/\.test\.(ts|tsx)$/.test(entry.name)
    ) {
      out.push(full);
    }
  }
  return out;
}

function stripComments(line) {
  return line.replace(/\/\/.*$/, "");
}

function main() {
  const files = [...walk(srcDir), ...walk(messageUiSrcDir)];
  const themeColors = readThemeColors(path.join(srcDir, "styles", "globals.css"));
  const violations = [];

  for (const file of files) {
    const rel = path.relative(desktopDir, file);
    const inMessageUi = file.startsWith(messageUiSrcDir + path.sep);
    const lines = fs.readFileSync(file, "utf8").split("\n");
    lines.forEach((rawLine, idx) => {
      if (rawLine.includes("lint-design-ignore")) return;
      const line = stripComments(rawLine);
      for (const rule of RULES) {
        rule.regex.lastIndex = 0;
        const match = rule.regex.exec(line);
        if (match) {
          violations.push({
            file: rel,
            line: idx + 1,
            rule: rule.id,
            token: match[0],
            message: rule.message,
          });
        }
      }
      for (const match of line.matchAll(TOKEN_CLASS_REGEX)) {
        if (themeColors.has(match[1])) continue;
        violations.push({
          file: rel,
          line: idx + 1,
          rule: "no-undefined-color-token",
          token: match[0],
          message: `globals.css has no --color-${match[1]}, so this class does nothing. Use a defined token.`,
        });
      }

      if (inMessageUi) {
        MESSAGE_UI_HOST_IMPORT_REGEX.lastIndex = 0;
        const hostMatch = MESSAGE_UI_HOST_IMPORT_REGEX.exec(line);
        if (hostMatch) {
          violations.push({
            file: rel,
            line: idx + 1,
            rule: "no-host-or-node-imports-in-message-ui",
            token: hostMatch[0],
            message:
              "packages/message-ui must remain host-agnostic (no electron, vscode, shiki, or Node built-in imports). Route through MessageHostAdapter instead.",
          });
        }
      }
    });
  }

  if (violations.length > 0) {
    console.error(`lint:design failed with ${violations.length} violation(s):\n`);
    for (const v of violations) {
      console.error(`  ${v.file}:${v.line} [${v.rule}] "${v.token}"`);
      console.error(`    -> ${v.message}`);
    }
    process.exit(1);
  }

  console.log(`lint:design passed (${files.length} source file(s) checked, 0 violations).`);
}

main();
