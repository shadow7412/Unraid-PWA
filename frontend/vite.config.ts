import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      registerType: "prompt",
      injectRegister: false,
      manifest: false,
      workbox: {
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: false,
        // The precache navigation fallback previously won even online and
        // could keep an installed client on an obsolete HTML entry point.
        // Fetch the HTML from the server; cached shell is for network failure only.
        navigateFallback: null,
        directoryIndex: null, // do not implicitly precache-match a navigation to "/"
        importScripts: ["clear-old-runtime-cache.js"],
        runtimeCaching: [
          {
            urlPattern: ({ sameOrigin, url }) => sameOrigin &&
              (url.pathname.startsWith("/terminal-api/") || url.pathname.startsWith("/api/")),
            handler: "NetworkOnly",
          },
          {
            urlPattern: ({ request, sameOrigin, url }) =>
              sameOrigin && request.mode === "navigate" &&
              (url.pathname === "/" || url.pathname === "/container-tool" || /^\/(?:storage|shares|docker|vms|terminal)\/?$/.test(url.pathname)),
            handler: "NetworkOnly",
            options: {
              precacheFallback: {fallbackURL:"/index.html"},
            },
          },
          {
            urlPattern: ({ request, sameOrigin }) =>
              sameOrigin && ["script", "style", "worker"].includes(request.destination),
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "unraid-pwa-assets",
            },
          },
          {
            urlPattern: ({ request, sameOrigin }) =>
              sameOrigin && request.destination === "image",
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "unraid-pwa-images",
              expiration: {
                maxEntries: 120,
                maxAgeSeconds: 30 * 24 * 60 * 60,
              },
            },
          },
        ],
      },
    }),
  ],
  server: {
    proxy: {
      "/api": {
        target: "http://localhost:3001",
        changeOrigin: false,
        ws: true,
      },
      "/health": {
        target: "http://localhost:3001",
        changeOrigin: true,
      },
    },
  },
});
