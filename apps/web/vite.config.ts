import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

// The app loads over file://, where Electron's header hooks don't apply; dev skips it (HMR needs inline scripts).
// The one frame allowed is the locked page for tutor-written visuals. Servers swap its scheme for 'self' (visual-frame.ts).
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src lati-visual:; object-src 'none'; base-uri 'none'; form-action 'none'";

function csp(): Plugin {
  return {
    name: "lati-csp",
    apply: "build",
    transformIndexHtml: (html) => html.replace("<head>", `<head>\n    <meta http-equiv="Content-Security-Policy" content="${CSP}" />`),
  };
}

export default defineConfig({
  // Relative, so the built app loads over file://.
  base: "./",
  plugins: [react(), tailwindcss(), csp()],
  build: { outDir: "dist", emptyOutDir: true, target: ["chrome120", "safari17", "firefox121"], rollupOptions: { input: ["index.html", "visual-check.html"] } },
  server: { port: 5733 },
});
