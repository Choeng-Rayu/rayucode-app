import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";

export default tseslint.config(
  {
    ignores: [
      "dist/**",
      "dist-electron/**",
      "release/**",
      "resources/**",
      ".engine/**",
      "prototype/**",
      "vscode/**",
      "node_modules/**",
      "scripts/**",
      "electron/preload.cjs",
      "electron-builder.config.mjs",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: [
      "src/**/*.{ts,tsx}",
      "electron/**/*.{ts,cts}",
      "packages/message-ui/src/**/*.{ts,tsx}",
    ],
    plugins: {
      "react-hooks": reactHooks,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/features/*/*"],
              message:
                "Cross-feature deep imports are banned. Import from the feature barrel '@/features/<name>' instead.",
            },
          ],
          paths: [
            {
              name: "@xterm/xterm",
              message:
                "@xterm/xterm is restricted to src/features/inspector/** and must be lazy-loaded.",
            },
            {
              name: "@xterm/addon-fit",
              message:
                "@xterm/addon-fit is restricted to src/features/inspector/** and must be lazy-loaded.",
            },
            {
              name: "shiki",
              message:
                "shiki is restricted to src/features/inspector/** and src/features/changes/** and must be lazy-loaded.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/features/inspector/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/features/*/*"],
              message:
                "Cross-feature deep imports are banned. Import from '@/features/<name>' instead.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["packages/message-ui/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["node:*", "@/*", "@shared/*"],
              message:
                "packages/message-ui must stay host-agnostic. Use relative imports or MessageHostAdapter instead.",
            },
          ],
          paths: [
            {
              name: "electron",
              message:
                "packages/message-ui cannot import electron directly; route via MessageHostAdapter.",
            },
            {
              name: "vscode",
              message:
                "packages/message-ui cannot import vscode directly; route via MessageHostAdapter.",
            },
            {
              name: "shiki",
              message:
                "packages/message-ui cannot bundle shiki directly; pass highlightCodeLines via MessageHostAdapter.",
            },
          ],
        },
      ],
    },
  },
  {
    files: ["src/features/changes/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@/features/*/*"],
              message:
                "Cross-feature deep imports are banned. Import from '@/features/<name>' instead.",
            },
          ],
          paths: [
            {
              name: "@xterm/xterm",
              message: "@xterm/xterm is restricted to src/features/inspector/**.",
            },
            {
              name: "@xterm/addon-fit",
              message: "@xterm/addon-fit is restricted to src/features/inspector/**.",
            },
          ],
        },
      ],
    },
  }
);
