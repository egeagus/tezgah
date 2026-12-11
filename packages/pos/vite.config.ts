import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './', // relative URLs: dist runs from any path on any static host
  build: { target: 'es2022' },
  plugins: [
    VitePWA({
      registerType: 'autoUpdate', // the generated registerSW.js only registers; no forced reload mid-order
      manifest: {
        name: 'Tezgah',
        short_name: 'Tezgah',
        description: 'USDC counter payments, confirmed on this device',
        lang: 'tr',
        start_url: '.',
        scope: '.',
        display: 'standalone',
        background_color: '#f2f3f0',
        theme_color: '#f2f3f0',
        icons: [
          { src: 'pwa-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'pwa-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'pwa-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      // Only build assets are precached; Horizon responses never are. The embedded fonts are, so an
      // installed POS keeps its type offline. The wallet SDK chunk is about 2.1 MB, over workbox's
      // 2 MiB default.
      workbox: { globPatterns: ['**/*.{js,css,html,woff2}'], maximumFileSizeToCacheInBytes: 4 * 1024 * 1024 },
    }),
  ],
});
