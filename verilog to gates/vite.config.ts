import { defineConfig } from 'vite';

export default defineConfig({
  // Relative base so the build works from any static host path (GitHub Pages, Cloudflare Pages).
  base: './',
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: true, chunkSizeWarningLimit: 2000 },
});
