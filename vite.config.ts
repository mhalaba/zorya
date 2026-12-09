import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const api = {
  "/api": { target: "http://127.0.0.1:8787", ws: true },
};

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/maplibre-gl")) return "maplibre";
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    host: true,
    proxy: api,
  },
  preview: {
    port: 5173,
    proxy: api,
  },
});
