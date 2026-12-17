import { defineConfig } from 'vite';

export default defineConfig({
    // относительные пути — сайт можно положить в любой подкаталог статического хостинга
    base: './',
    server: {
        host: '0.0.0.0',
        port: 5173,
        strictPort: true,
        allowedHosts: true,
    },
    preview: {
        host: '0.0.0.0',
        port: 4173,
        allowedHosts: true,
    },
    worker: {
        format: 'es',
    },
    build: {
        target: 'es2022',
        chunkSizeWarningLimit: 4000,
    },
});
