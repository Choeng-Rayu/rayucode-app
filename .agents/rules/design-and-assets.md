---
trigger: always_on
---

# RayuCode Client Design, Tokens & Verification Rule

1. **Source of Truth:** Always read `DESIGN.md` (and `vscode/VSCODE_DESIGN.md` for VS Code) and `src/styles/globals.css` / `vscode/webview/src/styles/globals.css` before touching any UI file. Visually match `prototype/` 1:1.
2. **Pre-Flight Check:** Run `node scripts/check-shadcn.mjs check <names...> --json` before coding. Reuse `src/components/ui/*` primitives restyled with `globals.css` semantic tokens.
3. **Strict Styling Ban:** Never introduce raw hex colors (`#...`), arbitrary Tailwind color values (`bg-[#...]`), default shadcn zinc/slate/gray classes, UI emojis, composer file chips, composer focus glow rings, or folder trees in v1.
4. **Feature Isolation:** Only import another feature through its `@/features/<name>` public barrel. Wrap every route/panel in `<SectionErrorBoundary>` and `<Suspense>` with a layout-matched skeleton.
5. **Mandatory Definition of Done:**
   - Desktop changes: run `pnpm verify` (`typecheck`, `lint`, `lint:design`, `test`, `build`) — must pass with 0 errors.
   - VS Code changes: run `pnpm verify:vscode`, `pnpm package:vscode`, and `pnpm test:release-scripts` — must pass with 0 errors.
   - Visually verify owned routes at `1440×934` in Dark (Rayu Green), Dark (Ocean Blue), and Light modes against `prototype/`.
