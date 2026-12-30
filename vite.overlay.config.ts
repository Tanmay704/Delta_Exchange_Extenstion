import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Content scripts cannot use ES module imports, so the overlay is bundled as one self-contained IIFE.
export default defineConfig({
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared') } },
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: false,
    target: 'es2022',
    lib: { entry: resolve(__dirname, 'src/overlay/overlay.ts'), formats: ['iife'], name: 'OcsOverlay', fileName: () => 'overlay.js' },
  },
});
