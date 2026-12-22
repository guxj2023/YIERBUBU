import { defineConfig } from 'vite';

export default defineConfig({
  build: {
    outDir: 'dist/frontend',
    rollupOptions: {
      input: ['index.html', 'settings.html', 'pet-menu.html', 'update.html', 'room.html'],
    },
  },
  server: {
    host: '127.0.0.1',
    port: 1420,
    strictPort: true,
    watch: {
      ignored: ['**/src-tauri/**', '**/KuroCat/**', '**/study/**'],
    },
  },
});
