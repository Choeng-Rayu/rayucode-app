import path from "node:path";
import { defineConfig, type PluginOption } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const rootDir = import.meta.dirname;

export default defineConfig({
  base: "./",
  // @tailwindcss/vite resolves peer `vite` types from the monorepo root (Vite 8) under pnpm 10
  // while vscode/ pins Vite 6; cast to this workspace's PluginOption to keep typecheck portable.
  plugins: [react(), tailwindcss() as unknown as PluginOption],
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "./webview/src"),
      "@shared": path.resolve(rootDir, "./shared"),
    },
  },
  server: {
    port: 5174,
    strictPort: true,
  },
  build: {
    outDir: path.resolve(rootDir, "./dist/extension"),
    emptyOutDir: false,
    assetsDir: "media",
    cssCodeSplit: false,
    sourcemap: Boolean(process.env.RAYU_SOURCEMAP),
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: path.resolve(rootDir, "./webview/src/main.tsx"),
      output: {
        format: "es",
        entryFileNames: "media/webview.js",
        chunkFileNames: "media/chunks/[name]-[hash].js",
        manualChunks(id) {
          if (!id.includes("node_modules")) return undefined;
          if (/node_modules[\\/](?:react|react-dom|scheduler)[\\/]/.test(id)) {
            return "vendor-react";
          }
          if (
            /node_modules[\\/](?:unified|remark-|rehype-|micromark|mdast-|unist-|vfile|hast-|bail|trough|zwitch|decode-named-character-reference|character-entities)/.test(
              id,
            )
          ) {
            return "vendor-markdown";
          }
          if (
            /node_modules[\\/](?:@radix-ui|radix-ui|@floating-ui)[\\/]/.test(id)
          ) {
            return "vendor-radix";
          }
          if (/node_modules[\\/](?:@tanstack|zustand|zod)[\\/]/.test(id)) {
            return "vendor-state";
          }
          return undefined;
        },
        assetFileNames: (assetInfo) => {
          const name = assetInfo.names?.[0] ?? assetInfo.name ?? "";
          if (name.endsWith(".css")) {
            return "media/webview.css";
          }
          return "media/assets/[name]-[hash][extname]";
        },
      },
    },
  },
});
