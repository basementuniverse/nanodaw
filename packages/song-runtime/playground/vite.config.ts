import { defineConfig } from 'vite';

// The playground reads songs from the repo's songs/ folder
export default defineConfig({
  server: { fs: { allow: ['../../..'] }, port: 5180 },
});
