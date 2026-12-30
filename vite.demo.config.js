import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';

export default defineConfig({
  root: resolve(import.meta.dirname, 'demo'),
  base: './',
  plugins: [tailwindcss()],
  build: {
    outDir: resolve(import.meta.dirname, 'docs'),
    emptyOutDir: true,
    sourcemap: false,
  },
  server: {
    port: 5173,
    open: false,
  },
});
