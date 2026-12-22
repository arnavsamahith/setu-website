import { defineConfig } from "astro/config";
export default defineConfig({
  site: "https://setuintelligence.vercel.app",
  build: { inlineStylesheets: "auto" },
  devToolbar: { enabled: false },
});
