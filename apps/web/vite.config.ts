import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

// One build, three modes: served by the local app (layer 1), by the attendee's own cloud
// stack (layer 2), or as the static public demo on dummy data (--mode static-demo, layer 3).
export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['brand/icon.svg', 'brand/auto-invent-logo.png'],
      manifest: {
        name: mode === 'static-demo' ? 'auto:Invent (demo)' : 'auto:Invent',
        short_name: 'auto:Invent',
        description: 'Your AWS re:Invent 2026 week, planned around the Strip.',
        theme_color: '#0b172a',
        background_color: '#0b172a',
        display: 'standalone',
        icons: [
          { src: 'brand/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'brand/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'brand/icon.svg', sizes: 'any', type: 'image/svg+xml' },
        ],
      },
      workbox: {
        navigateFallbackDenylist: [/^\/api\//, /^\/auth\//, /^\/callback/, /^\/logout/],
        globPatterns: ['**/*.{js,css,html,svg,png,woff2,json}'],
        maximumFileSizeToCacheInBytes: 6 * 1024 * 1024,
        runtimeCaching: [
          {
            // Map tiles for the Strip, so the map works with bad casino signal.
            urlPattern: /^https:\/\/(tiles\.openfreemap\.org|maps\.geo\.[a-z0-9-]+\.amazonaws\.com)\//,
            handler: 'StaleWhileRevalidate',
            options: { cacheName: 'map-tiles', expiration: { maxEntries: 3000, maxAgeSeconds: 60 * 60 * 24 * 30 } },
          },
        ],
      },
    }),
  ],
  // Read VITE_* variables from the repo-root .env (only VITE_-prefixed values reach the browser).
  envDir: '../..',
  worker: { format: 'es' },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://localhost:8485',
    },
  },
  build: {
    outDir: 'dist',
    chunkSizeWarningLimit: 2500,
  },
}));
