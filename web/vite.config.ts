import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const api = process.env.API_URL ?? "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  server: { port: 5173, proxy: { "/api": api, "/health": api, "/docs": api, "/openapi.json": api } },
  test: { environment: "jsdom", globals: true, css: { modules: { classNameStrategy: "non-scoped" } } },
});
