#!/bin/sh
# «Плоская» сборка: все файлы в одном каталоге (dist-flat/), без подпапок.
# Нужна для загрузки через веб-интерфейс GitHub, который не сохраняет структуру папок.
set -e
FLAT_BUILD=1 VITE_VENDOR_BASE= VITE_SAMPLES_BASE= npm run assets
npx tsc --noEmit
FLAT_BUILD=1 VITE_VENDOR_BASE= VITE_SAMPLES_BASE= npx vite build
