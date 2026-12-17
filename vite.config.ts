import { defineConfig } from 'vite';

/**
 * Обычная сборка (`npm run build`) — dist/ с подпапками assets, vendor, samples.
 * «Плоская» сборка (`npm run build:flat`) — dist-flat/, где ВСЕ файлы лежат в одном
 * каталоге. Нужна для загрузки через веб-интерфейс GitHub, который теряет структуру
 * папок, если перетаскивать файлы по отдельности.
 */
const FLAT = process.env.FLAT_BUILD === '1';

export default defineConfig({
    // относительные пути — сайт работает и в корне домена, и в подкаталоге (/repo-name/)
    base: './',
    publicDir: FLAT ? 'public-flat' : 'public',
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
        outDir: FLAT ? 'dist-flat' : 'dist',
        emptyOutDir: true,
        chunkSizeWarningLimit: 4000,
        assetsDir: FLAT ? '' : 'assets',
        rollupOptions: FLAT
            ? {
                  output: {
                      entryFileNames: '[name]-[hash].js',
                      chunkFileNames: '[name]-[hash].js',
                      assetFileNames: '[name]-[hash][extname]',
                  },
              }
            : undefined,
    },
});
