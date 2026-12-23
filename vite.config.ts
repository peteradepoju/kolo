import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// GitHub Pages serves the app at https://<user>.github.io/<repo>/, so every URL starts with the repo name.
// BASE_PATH lets a fork or a custom domain change it (use "/" for a custom domain).
const base = process.env.BASE_PATH ?? "/kolo/";

export default defineConfig({
  base,
  plugins: [react(), tailwindcss()],
  // The build must be reproducible, so that the hashes GitHub prints can be checked against the
  // hashes of the code your browser is running. A clock in the output would make that impossible.
  define: { __APP_VERSION__: JSON.stringify((process.env.GITHUB_SHA ?? "dev").slice(0, 7)) },
  build: { target: "es2022", sourcemap: false, chunkSizeWarningLimit: 900 },
  test: { environment: "node", include: ["src/**/*.test.ts"], setupFiles: ["src/test-setup.ts"] },
} as never);
