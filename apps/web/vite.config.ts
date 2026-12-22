import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * Production CSP as a meta tag: the app loads over file://, where Electron's
 * header hooks don't apply. Dev skips it (Vite's HMR needs inline scripts).
 */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'";

function csp(): Plugin {
  return {
    name: "lati-csp",
    apply: "build",
    transformIndexHtml: (html) => html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
  };
}

export default defineConfig({
  // Relative asset paths so the built app loads over file:// in Electron.
  base: "./",
  plugins: [react(), tailwindcss(), csp()],
  build: { outDir: "dist", emptyOutDir: true, target: ["chrome140", "safari18"] },
  server: { port: 5733 },
});
