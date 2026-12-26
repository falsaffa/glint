import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  plugins: [react()],
  server: {
    // Sign-in redirects back to localhost, and cookies don't carry over from 127.0.0.1.
    host: 'localhost',
    port: 1228,
    strictPort: true,
    // Keeps the browser on one origin, as in production.
    proxy: {
      '^/glint\\.': 'http://127.0.0.1:1229',
      '/auth/': 'http://127.0.0.1:1229',
      // How AI apps get access. /apps/authorize is the website's own page.
      '/.well-known/oauth-authorization-server': 'http://127.0.0.1:1229',
      '/apps/token': 'http://127.0.0.1:1229',
      '/scim/v2/': 'http://127.0.0.1:1229',
      // Images in documents, which Glint checks access to before sending them or the way to them.
      '^/images(/|\\?|$)': 'http://127.0.0.1:1229',
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test-setup.ts',
  },
});
