import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// base './' keeps every asset path relative, so the build works from any
// GitHub Pages sub-path (e.g. /Physics-Simulations/Phased%20Array%20Beamforming/web/).
export default defineConfig({
  base: './',
  plugins: [react()],
  worker: { format: 'es' },
  build: { chunkSizeWarningLimit: 5000 },
});
