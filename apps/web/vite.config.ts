import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

const backendOrigin = process.env.DEV_BACKEND_ORIGIN || `http://127.0.0.1:${process.env.DEV_BACKEND_PORT || '3090'}`;

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: backendOrigin,
        changeOrigin: false // Keep the browser Host for the backend's same-origin checks.
      }
    }
  }
});
