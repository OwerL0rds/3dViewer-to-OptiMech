/**
 * Копирует тяжёлые WASM-бинарники, шрифт и (для «плоской» сборки) примеры
 * в публичный каталог, который Vite затем просто копирует в результат.
 *
 * Обычная сборка:  public/vendor/{libredwg,occt,fonts}/…  → dist/vendor/…
 * Плоская сборка:  public-flat/…                          → dist-flat/… (всё в одном каталоге)
 *
 * Флаг FLAT_BUILD=1 включает плоский режим (см. npm run build:flat).
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FLAT = process.env.FLAT_BUILD === '1';
const OUT_ROOT = FLAT ? 'public-flat' : 'public/vendor';

/** Плоский режим кладёт файл в корень выходного каталога, обычный — сохраняет подпапку. */
const outPath = (subPath) => join(root, OUT_ROOT, FLAT ? subPath.split('/').pop() : subPath);

const copies = [
    // LibreDWG: чтение DWG и конвертация в DXF прямо в браузере
    { from: 'node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.js', to: 'libredwg/libredwg-web.js' },
    { from: 'node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm', to: 'libredwg/libredwg-web.wasm' },
    // OpenCascade (occt-import-js): STEP / IGES / BREP → сетка
    { from: 'node_modules/occt-import-js/dist/occt-import-js.js', to: 'occt/occt-import-js.js' },
    { from: 'node_modules/occt-import-js/dist/occt-import-js.wasm', to: 'occt/occt-import-js.wasm' },
    { from: 'node_modules/occt-import-js/dist/license.occt.txt', to: 'occt/license.occt.txt', optional: true },
    {
        from: 'node_modules/occt-import-js/dist/license.occt-import-js.txt',
        to: 'occt/license.occt-import-js.txt',
        optional: true,
    },
    // rhino3dm: чтение 3DM (Rhino) и триангуляция поверхностей
    { from: 'node_modules/rhino3dm/rhino3dm.wasm', to: 'rhino3dm/rhino3dm.wasm' },
    // web-ifc: IFC (BIM) → сетка, однопоточная сборка
    { from: 'node_modules/web-ifc/web-ifc.wasm', to: 'web-ifc/web-ifc.wasm' },
    // Шрифт для текста на чертежах (нужна кириллица). Лежит в репозитории (assets/fonts),
    // чтобы сборка работала и на CI, где системных шрифтов DejaVu может не быть.
    { from: 'assets/fonts/DejaVuSans.ttf', to: 'fonts/DejaVuSans.ttf' },
];

let copied = 0;
for (const { from, to, optional } of copies) {
    const src = isAbsolute(from) ? from : join(root, from);
    if (!existsSync(src)) {
        if (!optional) console.warn(`[assets] пропущено (нет файла): ${from}`);
        continue;
    }
    const dst = outPath(to);
    mkdirSync(dirname(dst), { recursive: true });
    const fresh = existsSync(dst) && statSync(dst).mtimeMs >= statSync(src).mtimeMs;
    if (!fresh) {
        copyFileSync(src, dst);
        copied++;
    }
}

// .nojekyll — чтобы GitHub Pages не пытался обрабатывать файлы через Jekyll
if (FLAT) {
    mkdirSync(join(root, OUT_ROOT), { recursive: true });
    writeFileSync(join(root, OUT_ROOT, '.nojekyll'), '');
}

// В плоской сборке примеры тоже переезжают в корень: public/samples/* → public-flat/*
if (FLAT) {
    const samplesDir = join(root, 'public/samples');
    const targetDir = join(root, OUT_ROOT);
    mkdirSync(targetDir, { recursive: true });
    for (const file of readdirSync(samplesDir)) {
        const src = join(samplesDir, file);
        if (!statSync(src).isFile()) continue;
        const dst = join(targetDir, file);
        const fresh = existsSync(dst) && statSync(dst).mtimeMs >= statSync(src).mtimeMs;
        if (!fresh) {
            copyFileSync(src, dst);
            copied++;
        }
    }
}

console.log(`[assets] режим: ${FLAT ? 'плоский (dist-flat)' : 'обычный (dist)'}, скопировано файлов: ${copied}`);
