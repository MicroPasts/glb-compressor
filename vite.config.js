import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [tailwindcss()],
  build: {
    lib: {
      entry: resolve(import.meta.dirname, 'src/index.js'),
      name: 'GlbCompressor',
      formats: ['es', 'umd'],
      fileName: (format) =>
        format === 'es' ? 'glb-compressor.es.js' : 'glb-compressor.umd.cjs',
    },
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    cssFileName: 'glb-compressor',
    rollupOptions: {
      external: [],
      output: {
        exports: 'named',
      },
    },
  },
});
