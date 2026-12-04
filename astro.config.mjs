import { defineConfig } from "astro/config";
export default defineConfig({
  site: "https://setu-energy.vercel.app",
  build: { inlineStylesheets: "auto" },
  devToolbar: { enabled: false },
});
