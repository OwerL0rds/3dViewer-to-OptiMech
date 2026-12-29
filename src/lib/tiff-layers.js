/**
 * Слои Photoshop внутри TIFF (тег 37724 ImageSourceData, формат MIB8 little-endian).
 * Читает: имя (Unicode или Pascal), прямоугольник, видимость, непрозрачность и каналы RGB + альфа.
 * Сжатие каналов: RAW, RLE (PackBits; счётчики строк little-endian, как и весь блок), ZIP (zlib). Видимость по спецификации PSD:
 * бит 2 поля flags = 1 означает «скрыт».
 */

const SIGNATURE = 'Adobe Photoshop Document Data Block\0';

function readStr(bytes, pos, len) {
    let s = '';
    for (let i = 0; i < len; i++) s += String.fromCharCode(bytes[pos + i]);
    return s;
}

/** Ключ хранится в файле задом наперёд (little-endian): 'ryaL' = 'Layr'. */
function keyOf(bytes, pos) {
    return String.fromCharCode(bytes[pos + 3], bytes[pos + 2], bytes[pos + 1], bytes[pos]);
}

function decodeUtf16le(bytes, pos, len) {
    let s = '';
    for (let i = 0; i + 1 < len; i += 2) s += String.fromCharCode(bytes[pos + i] | (bytes[pos + i + 1] << 8));
    return s;
}

async function inflateZlib(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

function unpackBits(src, out, outLen) {
    let i = 0, o = 0;
    while (i < src.length && o < outLen) {
        const n = src[i++];
        if (n < 128) {
            for (let k = 0; k <= n && o < outLen; k++) out[o++] = src[i++];
        } else if (n > 128) {
            const v = src[i++];
            for (let k = 0; k < 257 - n && o < outLen; k++) out[o++] = v;
        }
    }
    return out;
}

/** Разбор блока слоёв. Возвращает { layers: [...], width, height } или null. */
export async function readPsdLayers(bytes, canvasW, canvasH) {
    if (!bytes || bytes.length < 60) return null;
    const sig = readStr(bytes, 0, SIGNATURE.length);
    if (sig !== SIGNATURE) return null;
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    let pos = SIGNATURE.length;
    // Блоки верхнего уровня: 'MIB8' + ключ + размер(4, LE) + данные
    while (pos + 12 <= bytes.length) {
        if (readStr(bytes, pos, 4) !== 'MIB8') break;
        const key = keyOf(bytes, pos + 4);
        const size = dv.getUint32(pos + 8, true);
        const start = pos + 12;
        if (key === 'Layr' || key === 'LMsk') {
            return await parseLayerBlock(bytes, dv, start, start + size, canvasW, canvasH);
        }
        pos = start + size + ((size & 1) ? 1 : 0);
    }
    return null;
}

async function parseLayerBlock(bytes, dv, start, end, canvasW, canvasH) {
    let pos = start;
    let count = dv.getInt16(pos, true);
    pos += 2;
    const hasAlphaMerged = count < 0;
    count = Math.abs(count);
    const records = [];
    for (let li = 0; li < count; li++) {
        const top = dv.getInt32(pos, true);
        const left = dv.getInt32(pos + 4, true);
        const bottom = dv.getInt32(pos + 8, true);
        const right = dv.getInt32(pos + 12, true);
        pos += 16;
        const nch = dv.getUint16(pos, true);
        pos += 2;
        const chans = [];
        for (let c = 0; c < nch; c++) {
            chans.push({ id: dv.getInt16(pos, true), len: dv.getUint32(pos + 2, true) });
            pos += 6;
        }
        // 'MIB8' + ключ режима наложения (в LE тоже задом наперёд)
        pos += 8;
        const opacity = bytes[pos];
        const flags = bytes[pos + 2];
        pos += 4;
        const extraLen = dv.getUint32(pos, true);
        pos += 4;
        const extraEnd = pos + extraLen;
        const maskLen = dv.getUint32(pos, true);
        pos += 4 + maskLen;
        const rangesLen = dv.getUint32(pos, true);
        pos += 4 + rangesLen;
        const nameLen = bytes[pos];
        let name = readStr(bytes, pos + 1, nameLen);
        pos += 1 + nameLen;
        // имя дополняется до кратного 4 байтам (включая байт длины)
        const pad = (4 - ((1 + nameLen) % 4)) % 4;
        pos += pad;
        // дополнительные блоки: 'MIB8' + ключ + длина(4, LE) + данные
        while (pos + 12 <= extraEnd && readStr(bytes, pos, 4) === 'MIB8') {
            const k = keyOf(bytes, pos + 4);
            const len = dv.getUint32(pos + 8, true);
            const dataPos = pos + 12;
            if (k === 'luni') name = decodeUtf16le(bytes, dataPos + 4, len - 4);
            pos = dataPos + len + ((len & 1) ? 1 : 0);
        }
        pos = extraEnd;
        records.push({
            name,
            top, left, bottom, right,
            opacity,
            visible: !(flags & 2),
            channels: chans,
        });
    }
    // Данные каналов идут сразу после записей, по порядку слоёв и каналов
    let dataPos = pos;
    const W = canvasW, H = canvasH;
    for (const rec of records) {
        const w = Math.max(0, rec.right - rec.left);
        const h = Math.max(0, rec.bottom - rec.top);
        const rgba = new Uint8ClampedArray(w * h * 4);
        for (const ch of rec.channels) {
            const compression = dv.getUint16(dataPos, true);
            const dataLen = ch.len - 2;
            const raw = bytes.subarray(dataPos + 2, dataPos + 2 + dataLen);
            dataPos += ch.len;
            if (w === 0 || h === 0) continue;
            let plane;
            if (compression === 0) {
                plane = raw.subarray(0, w * h);
            } else if (compression === 1) {
                // PackBits: счётчики строк (2 байта на строку), порядок байт как у всего блока (little-endian)
                const rowCounts = new Uint16Array(h);
                let p = 0;
                for (let y = 0; y < h; y++) {
                    rowCounts[y] = raw[p] | (raw[p + 1] << 8);
                    p += 2;
                }
                plane = new Uint8Array(w * h);
                let o = 0;
                for (let y = 0; y < h; y++) {
                    const rowLen = rowCounts[y];
                    const row = unpackBits(raw.subarray(p, p + rowLen), new Uint8Array(w), w);
                    plane.set(row, o);
                    o += w;
                    p += rowLen;
                }
            } else if (compression === 2 || compression === 3) {
                plane = (await inflateZlib(raw)).subarray(0, w * h);
            } else {
                continue;
            }
            // id: 0 = R, 1 = G, 2 = B, -1 = альфа
            const off = ch.id === -1 ? 3 : ch.id;
            if (off < 0 || off > 3) continue;
            for (let i = 0; i < w * h; i++) rgba[i * 4 + off] = plane[i];
        }
        // каналы, которых нет, — непрозрачные (RGB) или полностью непрозрачные альфа
        const hasAlpha = rec.channels.some((c) => c.id === -1);
        for (let i = 0; i < w * h; i++) {
            if (!hasAlpha) rgba[i * 4 + 3] = 255;
        }
        rec.rgba = rgba;
        rec.w = w;
        rec.h = h;
        rec.visibleAlphaMerged = hasAlphaMerged;
        delete rec.channels;
    }
    return { layers: records, width: W, height: H };
}

/** Собирает видимые слои в один RGBA-буфер размера холста (порядок записей PSD: первый — нижний). */
export function compositeLayers(layers, width, height, visibility) {
    const out = new Uint8ClampedArray(width * height * 4);
    for (let i = 0; i < out.length; i += 4) { out[i + 3] = 0; }
    // В записях PSD первый слой — нижний, поэтому накладываем по порядку
    for (let li = 0; li < layers.length; li++) {
        const rec = layers[li];
        if (!visibility[li]) continue;
        const { rgba, w, h, opacity } = rec;
        const alphaScale = opacity / 255;
        for (let y = 0; y < h; y++) {
            const dy = rec.top + y;
            if (dy < 0 || dy >= height) continue;
            for (let x = 0; x < w; x++) {
                const dx = rec.left + x;
                if (dx < 0 || dx >= width) continue;
                const si = (y * w + x) * 4;
                const di = (dy * width + dx) * 4;
                const sa = (rgba[si + 3] / 255) * alphaScale;
                if (sa <= 0) continue;
                const da = out[di + 3] / 255;
                const oa = sa + da * (1 - sa);
                for (let c = 0; c < 3; c++) {
                    out[di + c] = oa > 0 ? ((rgba[si + c] * sa + out[di + c] * da * (1 - sa)) / oa) : 0;
                }
                out[di + 3] = oa * 255;
            }
        }
    }
    return out;
}
