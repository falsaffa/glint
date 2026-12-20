import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 1228,
    strictPort: true,
    // Keeps the browser on one origin, as in production.
    proxy: { '^/glint\\.': 'http://127.0.0.1:1229' },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test-setup.ts',
  },
});
