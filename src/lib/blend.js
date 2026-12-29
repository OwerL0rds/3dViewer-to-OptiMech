/**
 * Режимы наложения слоёв Photoshop и сборка слоёв в один RGBA-буфер.
 * Формулы по спецификации W3C Compositing and Blending (те же, что использует Photoshop).
 * Пиксели — прямая (не премультиплицированная) альфа, 0..255.
 */

/** Ключ режима (4 символа из файла) → название по-русски, как в Photoshop. */
export const BLEND_LABELS = {
    norm: 'Нормальный',
    diss: 'Растворение',
    dark: 'Затемнение',
    mul: 'Умножение',
    idiv: 'Затемнение основы',
    lbrn: 'Линейный затемнитель',
    dkCl: 'Более тёмный цвет',
    lite: 'Осветление',
    scrn: 'Экран',
    div: 'Осветление основы',
    lddg: 'Линейный осветлитель',
    lgCl: 'Более светлый цвет',
    over: 'Перекрытие',
    sLit: 'Мягкий свет',
    hLit: 'Жёсткий свет',
    vLit: 'Яркий свет',
    lLit: 'Линейный свет',
    pLit: 'Точечный свет',
    hMix: 'Жёсткое смешение',
    diff: 'Разница',
    smud: 'Исключение',
    fsub: 'Вычитание',
    fdiv: 'Разделить',
    hue: 'Цветовой тон',
    sat: 'Насыщенность',
    colr: 'Цвет',
    lum: 'Яркость',
    pass: 'Сквозной (группа)',
};

export function blendLabel(key) {
    return BLEND_LABELS[key] || `Неизвестный (${key})`;
}

const SEPARABLE = new Set(['norm', 'diss', 'dark', 'mul', 'idiv', 'lbrn', 'lite', 'scrn', 'div', 'lddg',
    'over', 'sLit', 'hLit', 'vLit', 'lLit', 'pLit', 'hMix', 'diff', 'smud', 'fsub', 'fdiv']);
const NON_SEPARABLE = new Set(['dkCl', 'lgCl', 'hue', 'sat', 'colr', 'lum']);

function colorBurn(b, s) {
    if (b >= 1) return 1;
    if (s <= 0) return 0;
    return 1 - Math.min(1, (1 - b) / s);
}
function colorDodge(b, s) {
    if (b <= 0) return 0;
    if (s >= 1) return 1;
    return Math.min(1, b / (1 - s));
}
function screen(b, s) { return b + s - b * s; }
function hardLight(b, s) { return s <= 0.5 ? b * 2 * s : screen(b, 2 * s - 1); }
function softLight(b, s) {
    if (s <= 0.5) return b - (1 - 2 * s) * b * (1 - b);
    const d = b <= 0.25 ? ((16 * b - 12) * b + 4) * b : Math.sqrt(b);
    return b + (2 * s - 1) * (d - b);
}

/** Разделяемые режимы: каждый канал независимо. */
function separable(mode, b, s) {
    switch (mode) {
        case 'norm': case 'diss': return s;
        case 'dark': return Math.min(b, s);
        case 'mul': return b * s;
        case 'idiv': return colorBurn(b, s);
        case 'lbrn': return Math.max(0, b + s - 1);
        case 'lite': return Math.max(b, s);
        case 'scrn': return screen(b, s);
        case 'div': return colorDodge(b, s);
        case 'lddg': return Math.min(1, b + s);
        case 'over': return hardLight(s, b);
        case 'sLit': return softLight(b, s);
        case 'hLit': return hardLight(b, s);
        case 'vLit': return s <= 0.5 ? colorBurn(b, 2 * s) : colorDodge(b, 2 * s - 1);
        case 'lLit': return s <= 0.5 ? Math.max(0, b + 2 * s - 1) : Math.min(1, b + 2 * s - 1 + 0);
        case 'pLit': return s <= 0.5 ? Math.min(b, 2 * s) : Math.max(b, 2 * s - 1);
        case 'hMix': return b + s >= 1 ? 1 : 0;
        case 'diff': return Math.abs(b - s);
        case 'smud': return b + s - 2 * b * s;
        case 'fsub': return Math.max(0, b - s);
        case 'fdiv': return s <= 0 ? 1 : Math.min(1, b / s);
        default: return s;
    }
}

const lum = (c) => 0.3 * c[0] + 0.59 * c[1] + 0.11 * c[2];
function clipColor(c) {
    const l = lum(c);
    const n = Math.min(c[0], c[1], c[2]);
    const x = Math.max(c[0], c[1], c[2]);
    let out = c;
    if (n < 0) out = out.map((v) => l + ((v - l) * l) / (l - n));
    if (x > 1) out = out.map((v) => l + ((v - l) * (1 - l)) / (x - l));
    return out;
}
function setLum(c, l) {
    const d = l - lum(c);
    return clipColor([c[0] + d, c[1] + d, c[2] + d]);
}
function sat(c) { return Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]); }
function setSat(c, s) {
    const out = [0, 0, 0];
    const max = Math.max(c[0], c[1], c[2]);
    const min = Math.min(c[0], c[1], c[2]);
    if (max > min) {
        for (let i = 0; i < 3; i++) out[i] = ((c[i] - min) * s) / (max - min);
    }
    return out;
}

/** Несепарабельные режимы: работают с тройкой RGB целиком. */
function nonSeparable(mode, cb, cs) {
    switch (mode) {
        case 'hue': return setLum(setSat(cs, sat(cb)), lum(cb));
        case 'sat': return setLum(setSat(cb, sat(cs)), lum(cb));
        case 'colr': return setLum(cs, lum(cb));
        case 'lum': return setLum(cb, lum(cs));
        case 'dkCl': return lum(cs) < lum(cb) ? cs : cb;
        case 'lgCl': return lum(cs) > lum(cb) ? cs : cb;
        default: return cs;
    }
}

/**
 * Накладывает слои (первый — самый нижний) на прозрачную основу.
 * layers: [{ rgba, w, h, top, left, opacity (0..255), blend (ключ) }] — уже отфильтрованные по видимости.
 * Возвращает straight-альфа RGBA размера width×height.
 */
export function compositeStack(layers, width, height) {
    const n = width * height;
    const out = new Float32Array(n * 4); // straight-цвет 0..1 и альфа 0..1
    const cb = [0, 0, 0];
    const cs = [0, 0, 0];
    for (const layer of layers) {
        const { rgba, w, h, top, left, opacity } = layer;
        const mode = SEPARABLE.has(layer.blend) || NON_SEPARABLE.has(layer.blend) ? layer.blend : 'norm';
        const opA = opacity / 255;
        if (opA <= 0) continue;
        for (let y = 0; y < h; y++) {
            const dy = top + y;
            if (dy < 0 || dy >= height) continue;
            for (let x = 0; x < w; x++) {
                const dx = left + x;
                if (dx < 0 || dx >= width) continue;
                const si = (y * w + x) * 4;
                const as = (rgba[si + 3] / 255) * opA;
                if (as <= 0) continue;
                const di = (dy * width + dx) * 4;
                const ab = out[di + 3];
                const ar = as + ab - as * ab;
                if (ar <= 0) continue;
                for (let c = 0; c < 3; c++) {
                    cb[c] = ab > 0 ? out[di + c] : 0;
                    cs[c] = rgba[si + c] / 255;
                }
                let B;
                if (mode === 'norm' || SEPARABLE.has(mode)) {
                    B = [separable(mode, cb[0], cs[0]), separable(mode, cb[1], cs[1]), separable(mode, cb[2], cs[2])];
                } else {
                    B = nonSeparable(mode, cb, cs);
                }
                const k = as / ar;
                for (let c = 0; c < 3; c++) {
                    out[di + c] = (1 - k) * cb[c] + k * ((1 - ab) * cs[c] + ab * B[c]);
                }
                out[di + 3] = ar;
            }
        }
    }
    const res = new Uint8ClampedArray(n * 4);
    for (let i = 0; i < n * 4; i++) res[i] = Math.round(out[i] * 255);
    return res;
}

/** Сравнение двух RGBA-буферов: средняя и максимальная разница по каналам и доля пикселей с разницей > 2. */
export function compareRgba(a, b) {
    let sum = 0, max = 0, bad = 0;
    const n = Math.min(a.length, b.length) / 4;
    for (let i = 0; i < n; i++) {
        let pixelMax = 0;
        for (let c = 0; c < 3; c++) {
            const d = Math.abs(a[i * 4 + c] - b[i * 4 + c]);
            sum += d;
            if (d > max) max = d;
            if (d > pixelMax) pixelMax = d;
        }
        if (pixelMax > 2) bad++;
    }
    return { mean: sum / (n * 3), max, badPercent: n ? (bad / n) * 100 : 0 };
}
