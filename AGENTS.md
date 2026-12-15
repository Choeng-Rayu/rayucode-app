# RayuCode App (`rayucode-app`) Guidelines

## Architecture & Engine Boundary

- `rayucode-app` is the standalone React 19 + TypeScript client monorepo for **both RayuCode Desktop** (Electron, root `src/`, `electron/`) **and RayuCode for VS Code** (`vscode/`), so both React clients share design tokens, patterns, and reusable components cleanly.
- The shared Rust coding engine (`crates/`, `src/`, `rayu` daemon binary) and shared TypeScript packages (`@rayu-dev/rayucode-sdk`, `@rayu-dev/rayucode-session-core`, `@rayu-dev/rayucode-ui`) live in `Choeng-Rayu/rayucode-v2` and are configured in `engine.json` (`"version": "latest"` by default, or an explicit release tag).
- Both Desktop and VS Code consume the same Rust `rayu` engine binary: Desktop stages it at build time and VS Code automatically downloads & auto-updates the verified `rayu` binary from `Choeng-Rayu/rayucode-v2` GitHub Releases.
- `prototype/` (mirrored from `../rayucode-v2/prototype/`) is the frozen HTML/CSS visual golden baseline shared by RayuCode Desktop and VS Code, codified in `DESIGN.md` and `vscode/VSCODE_DESIGN.md`.

## Desktop & VS Code UI Rules (`src/`, `electron/`, `vscode/`)

1. **Read Authority Files First:** Before writing any UI code, read `DESIGN.md` (and `vscode/VSCODE_DESIGN.md` for VS Code), `src/styles/globals.css`, and the matching `prototype/*.html` reference file.
2. **Single-Source Tailwind v4 Styling:**
   - All theme/accent colors, borders, specular bevels, and surfaces MUST come from semantic tokens in `src/styles/globals.css` / `vscode/webview/src/styles/globals.css`.
   - Raw hex literals (`#...`), arbitrary Tailwind color classes (`bg-[#...]`), default shadcn zinc/slate/gray classes, and UI emojis in TSX are forbidden and fail `pnpm lint:design` / `pnpm lint:design:vscode`.
3. **Mandatory Pre-Flight shadcn/ui Check:**
   - Run `node scripts/check-shadcn.mjs check <names...> --json` before building UI.
   - Reuse installed Radix/shadcn primitives from `src/components/ui/*` or install missing ones via `node scripts/check-shadcn.mjs ensure <names...>`.
4. **Feature-Sliced Encapsulation & React 19 Patterns:**
   - Business domains live in `src/features/<name>/` and `vscode/webview/src/features/<name>/`.
   - Import another feature ONLY from `@/features/<name>` barrel exports (enforced by ESLint `no-restricted-imports` and `vscode/scripts/lint-design.mjs`).
   - Lazy-load heavy libraries (`@xterm/xterm`, `shiki`) via `React.lazy` + `<Suspense>` with zero-CLS skeletons and `<SectionErrorBoundary>`.
5. **Standard Commands:**
   - Sync shared TS engine packages: `pnpm sync:engine && pnpm build:engine`
   - Full Desktop verification gate: `pnpm verify` (`typecheck && lint && lint:design && test && build`)
   - Full VS Code verification gate: `pnpm verify:vscode` + `pnpm package:vscode` + `pnpm test:release-scripts`
   - Package local Desktop installers: `pnpm stage:binary` then `pnpm package:mac | pnpm package:win | pnpm package:linux`

## Development Workflow

- Use the user's configured Git identity (`Choeng Rayu <choengrayu307@gmail.com>`).
- `engine.json` defaults to `"version": "latest"`; when testing against a specific or newest published `Choeng-Rayu/rayucode-v2` engine release (or pinning one via `pnpm engine:latest:pin`), run `pnpm sync:engine && pnpm install && pnpm build:engine && pnpm verify && pnpm verify:vscode`.
