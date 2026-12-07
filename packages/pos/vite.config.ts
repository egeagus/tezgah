import { defineConfig } from 'vite';

export default defineConfig({
  base: './', // relative URLs: dist runs from any path on any static host
  build: { target: 'es2022' },
});
