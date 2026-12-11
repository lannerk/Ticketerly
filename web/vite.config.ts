import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// 原型/开发默认走假数据；VITE_API_MODE=real 时走真 API
export default defineConfig({
  plugins: [react()],
  server: {
    host: '0.0.0.0',
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:8080', changeOrigin: true },
    },
  },
  build: { outDir: 'dist', sourcemap: false, chunkSizeWarningLimit: 1200 },
});
