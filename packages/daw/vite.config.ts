import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  // Use the runtime's TypeScript source, so edits to it show up without a build
  resolve: { conditions: ['source', ...defaultClientConditions] },
  // The demo menu reads songs from the repo's songs/ folder
  server: { fs: { allow: ['../..'] }, port: 5181 },
});
