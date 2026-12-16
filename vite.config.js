import { defineConfig } from "vite";

export default defineConfig({
  clearScreen: false,
  server: {
    host: "127.0.0.1",
    port: 1420,
    strictPort: true,
    watch: { ignored: ["**/src-tauri/**", "**/target/**"] },
  },
  optimizeDeps: {
    include: [
      "monaco-editor",
      "@tauri-apps/api/core",
      "@tauri-apps/api/window",
      "@tauri-apps/api/webview",
      "@tauri-apps/api/event",
      "@tauri-apps/plugin-dialog",
      "@xterm/xterm",
      "@xterm/addon-fit",
      "pdfjs-dist",
      "fflate",
    ],
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: process.env.TAURI_ENV_PLATFORM === "windows" ? "chrome105" : "es2022",
    minify: "esbuild",
  },
});
