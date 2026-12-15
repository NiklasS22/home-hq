import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: { '/api': 'http://localhost:3001' },
    // The Setup tab imports ../docs/guides; allow only that folder outside web/ (not the repo root with .env).
    fs: { allow: [here('.'), here('../docs/guides')] },
  },
});
