import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';

const backendUrl = process.env.VITE_SERVER_URL || 'http://127.0.0.1:2567';

export default defineConfig({
  root: path.resolve(import.meta.dirname, 'src'),
  publicDir: false,
  plugins: [react()],
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 2000,
  },
  server: {
    host: '127.0.0.1',
    port: 5000,
    fs: { allow: [path.resolve(import.meta.dirname), path.resolve(import.meta.dirname, '../config')] },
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
});
