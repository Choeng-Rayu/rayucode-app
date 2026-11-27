# RayuCode Desktop (`rayucode-app`) Guidelines

## Architecture & Engine Boundary

- `rayucode-app` is the standalone Electron + React 19 + TypeScript desktop client for RayuCode.
- The shared Rust coding engine (`crates/`, `rayu` daemon binary) and shared TypeScript packages (`@rayu-dev/rayucode-sdk`, `@rayu-dev/rayucode-session-core`, `@rayu-dev/rayucode-ui`) live in `Choeng-Rayu/rayucode-v2` and are pinned by `engine.json`.
- `prototype/` is the frozen HTML/CSS visual golden baseline for RayuCode Desktop, codified in `DESIGN.md`.

## Desktop UI Rules (`src/`, `electron/`)

1. **Read Authority Files First:** Before writing any UI code, read `DESIGN.md`, `src/styles/globals.css`, and the matching `prototype/*.html` reference file.
2. **Single-Source Tailwind v4 Styling:**
   - All theme/accent colors, borders, specular bevels, and surfaces MUST come from semantic tokens in `src/styles/globals.css`.
   - Raw hex literals (`#...`), arbitrary Tailwind color classes (`bg-[#...]`), default shadcn zinc/slate/gray classes, and UI emojis in TSX are forbidden and fail `pnpm lint:design`.
3. **Mandatory Pre-Flight shadcn/ui Check:**
   - Run `node scripts/check-shadcn.mjs check <names...> --json` before building UI.
   - Reuse installed Radix/shadcn primitives from `src/components/ui/*` or install missing ones via `node scripts/check-shadcn.mjs ensure <names...>`.
4. **Feature-Sliced Encapsulation & React 19 Patterns:**
   - Business domains live in `src/features/<name>/` (`__tests__/`, `api/`, `components/`, `constants/`, `hooks/`, `schemas/`, `types/`, `index.ts`).
   - Import another feature ONLY from `@/features/<name>` barrel exports (enforced by ESLint `no-restricted-imports`).
   - Lazy-load heavy libraries (`@xterm/xterm`, `shiki`) via `React.lazy` + `<Suspense>` with zero-CLS skeletons and `<SectionErrorBoundary>`.
5. **Standard Commands:**
   - Sync shared TS engine packages: `pnpm sync:engine && pnpm build:engine`
   - Full verification gate: `pnpm verify` (`typecheck && lint && lint:design && test && build`)
   - Package local installers: `pnpm stage:binary` then `pnpm package:mac | pnpm package:win | pnpm package:linux`

## Development Workflow

- Use the user's configured Git identity (`Choeng Rayu <choengrayu307@gmail.com>`).
- Update `engine.json` when bumping the pinned `Choeng-Rayu/rayucode-v2` engine release, then run `pnpm sync:engine && pnpm install && pnpm build:engine && pnpm verify`.
