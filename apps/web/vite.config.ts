import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const target = `http://127.0.0.1:${process.env.HOA_SERVER_PORT || 4177}`;
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: { proxy: { "/api": target, "/ws": { target, ws: true }, "/.well-known": target } },
});
