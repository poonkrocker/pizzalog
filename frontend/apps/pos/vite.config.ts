import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';

export default defineConfig({
  plugins: [
    react(),
    {
      // El WebView embebido de Capacitor puede servir los assets sin charset y decodificarlos como Latin-1.
      name: 'force-utf8-scripts',
      transformIndexHtml: {
        order: 'post',
        handler: (html: string) => html.replace(/<script type="module"/g, '<script type="module" charset="utf-8"'),
      },
    },
  ],
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  build: {
    // Android 8.0/8.1 Oreo trae Chromium 61+ en su WebView de fábrica (y hasta Chrome 106 actualizado).
    // Transpila ??, ?., optional catch y sintaxis moderna también dentro de node_modules.
    target: 'chrome61',
    cssTarget: 'chrome61',
  },
  esbuild: { charset: 'ascii' },
  server: { port: 5174 },
});
