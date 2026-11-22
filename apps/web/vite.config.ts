import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// 開發時前端（5173）把 /api 與 /ws 轉給伺服器（3000），維持同源 cookie 與 Origin 檢查
const target = process.env.PLATFORM_SERVER ?? 'http://localhost:3000';

export default defineConfig({
  plugins: [react()],
  // 開發模式直接引用 workspace 內的遊戲原始碼（ADR-0005）；確保遊戲與平台用同一份 React
  resolve: { dedupe: ['react', 'react-dom'] },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      '/api': { target, changeOrigin: false },
      '/ws': { target, ws: true, changeOrigin: false },
    },
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 900,
  },
});
