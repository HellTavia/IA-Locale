import { defineConfig } from 'vite';

export default defineConfig({
  // chemins relatifs : nécessaire pour Electron et Capacitor
  base: './',
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2020',
  },
  server: { host: true },
});
