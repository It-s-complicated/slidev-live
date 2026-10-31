import { defineNuxtConfig } from 'nuxt/config';

export default defineNuxtConfig({
  compatibilityDate: "2026-01-01",
  ssr: false,
  modules: ["@nuxt/ui"],
  css: ["~/assets/main.css"],
  ui: { fonts: false, colorMode: false },
  devtools: { enabled: false },
  vite: {
    optimizeDeps: { include: ["@tanstack/vue-db"] },
    server: {
      cors: false,
      fs: { deny: ["**/.env*", "**/.dev.vars", "**/.celld/**", "**/*.token", "**/.git/**"] },
    },
  },
  routeRules: {
    "/**": {
      headers: {
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
      },
    },
  },
  devServer: { host: "127.0.0.1", port: 3040 },
  nitro: { devProxy: { "/api": { target: "http://127.0.0.1:3042/api", changeOrigin: true } } },
});
