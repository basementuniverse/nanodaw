import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    // ESM, and CommonJS for games whose TypeScript compiles to it (see scripts/finish-types.mjs)
    lib: { entry: 'src/index.ts', formats: ['es', 'cjs'], fileName: format => (format === 'es' ? 'song-runtime.js' : 'song-runtime.cjs') },
    target: 'es2022',
    sourcemap: true,
  },
});
