import { resolve } from 'node:path';
import { defineConfig, externalizeDepsPlugin } from 'electron-vite';
import react from '@vitejs/plugin-react';

const backendUrl = process.env.VITE_SERVER_URL || 'http://127.0.0.1:2567';

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: resolve(import.meta.dirname, 'out/main'),
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'electron/main.ts'),
        },
      },
    },
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      outDir: resolve(import.meta.dirname, 'out/preload'),
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'electron/preload.ts'),
        },
        output: {
          format: 'cjs',
          entryFileNames: '[name].cjs',
        },
      },
    },
  },
  renderer: {
    root: resolve(import.meta.dirname, 'src'),
    base: './',
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      port: 5001,
      fs: { allow: [resolve(import.meta.dirname), resolve(import.meta.dirname, '../config')] },
      proxy: {
        '/socket.io': {
          target: backendUrl,
          ws: true,
          changeOrigin: true,
        },
        '/api': {
          target: backendUrl,
          changeOrigin: true,
        },
      },
    },
    build: {
      outDir: resolve(import.meta.dirname, 'out/renderer'),
      emptyOutDir: true,
      chunkSizeWarningLimit: 2000,
      rollupOptions: {
        input: {
          index: resolve(import.meta.dirname, 'src/index.html'),
        },
      },
    },
  },
});
