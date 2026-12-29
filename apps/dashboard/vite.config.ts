import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const gateway = process.env.GATEWAY_URL ?? 'http://localhost:8080';

export default defineConfig({
  // The content security policy only allows fonts from files.
  build: { assetsInlineLimit: 0 },
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
    // The browser sees one origin, like behind the load balancer. Session cookies need that.
    proxy: { '/admin': gateway, '/v1': gateway },
  },
});
