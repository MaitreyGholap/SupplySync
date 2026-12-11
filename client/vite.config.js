import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    // In development the API runs separately; in production set VITE_API_URL instead.
    proxy: { '/api': 'http://localhost:5000' },
  },
});
