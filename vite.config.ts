import { defineConfig } from 'vite';

export default defineConfig({
  // Relative asset paths, so the built site works at a domain root or in a subfolder.
  base: './',
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
