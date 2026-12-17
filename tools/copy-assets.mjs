/**
 * Копирует тяжёлые WASM-бинарники из node_modules в public/vendor.
 * Так их не надо бандлить: они отдаются статикой и грузятся лениво,
 * только когда пользователь открывает DWG или STEP.
 */
import { copyFileSync, existsSync, mkdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const copies = [
    // LibreDWG: чтение DWG и конвертация в DXF прямо в браузере
    ['node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.js', 'public/vendor/libredwg/libredwg-web.js'],
    ['node_modules/@mlightcad/libredwg-web/wasm/libredwg-web.wasm', 'public/vendor/libredwg/libredwg-web.wasm'],
    // OpenCascade (occt-import-js): STEP / IGES / BREP → сетка
    ['node_modules/occt-import-js/dist/occt-import-js.js', 'public/vendor/occt/occt-import-js.js'],
    ['node_modules/occt-import-js/dist/occt-import-js.wasm', 'public/vendor/occt/occt-import-js.wasm'],
    // лицензии OCCT (в части версий пакета их нет — файл необязательный)
    ['node_modules/occt-import-js/dist/license.occt.txt', 'public/vendor/occt/license.occt.txt', true],
    ['node_modules/occt-import-js/dist/license.occt-import-js.txt', 'public/vendor/occt/license.occt-import-js.txt', true],
    // Шрифт для текста на чертежах (нужна кириллица).
    // Лежит в репозитории (assets/fonts), чтобы сборка работала и на CI, где
    // системных шрифтов DejaVu может не быть.
    ['assets/fonts/DejaVuSans.ttf', 'public/vendor/fonts/DejaVuSans.ttf'],
];

let copied = 0;
for (const [from, to, optional] of copies) {
    const src = isAbsolute(from) ? from : join(root, from);
    const dst = join(root, to);
    if (!existsSync(src)) {
        if (!optional) console.warn(`[assets] пропущено (нет файла): ${from}`);
        continue;
    }
    mkdirSync(dirname(dst), { recursive: true });
    const fresh = existsSync(dst) && statSync(dst).mtimeMs >= statSync(src).mtimeMs;
    if (!fresh) {
        copyFileSync(src, dst);
        copied++;
    }
}
console.log(`[assets] готово, скопировано файлов: ${copied}`);
