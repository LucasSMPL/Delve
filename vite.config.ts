import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  build: { target: "safari15", chunkSizeWarningLimit: 1500 },
  // Not Tauri's usual 1420, so it can run next to another Tauri app.
  server: { port: 1430, strictPort: true, watch: { ignored: ["**/src-tauri/**"] } },
});
