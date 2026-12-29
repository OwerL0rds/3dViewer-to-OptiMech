/**
 * Разбор PSD и PSB (Photoshop) в браузере: заголовок, ресурсы (XMP, ICC, разрешение),
 * слои с группами, видимостью, непрозрачностью и режимом наложения, а также встроенный композит.
 * Поддерживаются режимы RGB и Grayscale, глубина 8 и 16 бит (16 бит — старший байт), сжатие RAW/RLE/ZIP.
 * Маски слоёв и эффекты (тени, обводка) в композит слоёв не входят — это отмечается в результате.
 */

const PSB_LONG_KEYS = new Set(['LMsk', 'Lr16', 'Lr32', 'Layr', 'Mt16', 'Mt32', 'Mtrn', 'Alph', 'FMsk',
    'lnk2', 'FEid', 'FXid', 'PxSD']);

const COLOR_MODES = {
    0: 'Bitmap', 1: 'Grayscale', 2: 'Indexed', 3: 'RGB', 4: 'CMYK', 7: 'Multichannel', 8: 'Duotone', 9: 'Lab',
};

const RESOURCE_NAMES = {
    1005: 'Разрешение',
    1028: 'IPTC-метаданные',
    1034: 'Флаг копирайта',
    1036: 'Миниатюра',
    1039: 'Профиль ICC',
    1060: 'XMP-метаданные',
    1061: 'Копирайт (URL)',
    1077: 'Версии/отмены',
};

function str4(b, p) {
    return String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
}

function latin1(b, p, n) {
    let s = '';
    for (let i = 0; i < n; i++) s += String.fromCharCode(b[p + i]);
    return s;
}

function utf16be(b, p, bytes) {
    let s = '';
    for (let i = 0; i + 1 < bytes; i += 2) s += String.fromCharCode((b[p + i] << 8) | b[p + i + 1]);
    return s;
}

async function inflateZlib(bytes) {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

function unpackBits(src, out) {
    let i = 0, o = 0;
    const outLen = out.length;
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

/**
 * Декодирует один канал (plane) размером w×h в байты (по одному на отсчёт, старший байт для 16 бит).
 * data — байты канала, начиная с поля сжатия (2 байта). Для RLE строки длины хранятся до данных.
 */
async function decodeChannel(bytes, start, len, w, h, depth, psb) {
    const bps = depth === 16 ? 2 : 1;
    const rowBytes = w * bps;
    const total = rowBytes * h;
    const comp = (bytes[start] << 8) | bytes[start + 1];
    const body = bytes.subarray(start + 2, start + len);
    let raw;
    if (comp === 0) {
        raw = body.subarray(0, total);
    } else if (comp === 1) {
        const sizeLen = psb ? 4 : 2;
        const counts = new Uint32Array(h);
        let p = 0;
        for (let y = 0; y < h; y++) {
            counts[y] = psb
                ? ((body[p] << 24) | (body[p + 1] << 16) | (body[p + 2] << 8) | body[p + 3]) >>> 0
                : (body[p] << 8) | body[p + 1];
            p += sizeLen;
        }
        raw = new Uint8Array(total);
        let o = 0;
        for (let y = 0; y < h; y++) {
            const rowIn = body.subarray(p, p + counts[y]);
            unpackBits(rowIn, raw.subarray(o, o + rowBytes));
            o += rowBytes;
            p += counts[y];
        }
    } else if (comp === 2 || comp === 3) {
        raw = (await inflateZlib(body)).subarray(0, total);
        if (comp === 3 && bps === 1) {
            // Предсказатель: накопительная разность по строке
            for (let y = 0; y < h; y++) {
                for (let x = 1; x < w; x++) raw[y * w + x] = (raw[y * w + x] + raw[y * w + x - 1]) & 0xff;
            }
        }
    } else {
        throw new Error(`Неизвестное сжатие канала: ${comp}`);
    }
    // 16 бит: берём старший байт каждого отсчёта
    if (bps === 2) {
        const plane = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) plane[i] = raw[i * 2];
        return plane;
    }
    return raw;
}

/** Ресурсы изображения: [{ id, name, size, data }] */
function parseResources(bytes) {
    const list = [];
    let p = 0;
    while (p + 12 <= bytes.length && str4(bytes, p) === '8BIM') {
        const id = (bytes[p + 4] << 8) | bytes[p + 5];
        const nameLen = bytes[p + 6];
        let q = p + 7 + nameLen;
        if ((1 + nameLen) % 2) q++;
        const size = ((bytes[q] << 24) | (bytes[q + 1] << 16) | (bytes[q + 2] << 8) | bytes[q + 3]) >>> 0;
        const data = bytes.subarray(q + 4, q + 4 + size);
        list.push({ id, name: RESOURCE_NAMES[id] || `Ресурс ${id}`, size, data });
        p = q + 4 + size + (size % 2);
    }
    return list;
}

/** Описание профиля ICC: поле desc (ASCII или Unicode). */
function iccDescription(data) {
    if (!data || data.length < 132) return null;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const count = dv.getUint32(128);
    for (let i = 0; i < count && 132 + i * 12 + 12 <= data.length; i++) {
        const e = 132 + i * 12;
        if (latin1(data, e, 4) !== 'desc') continue;
        const off = dv.getUint32(e + 4);
        const size = dv.getUint32(e + 8);
        const type = latin1(data, off, 4);
        if (type === 'desc') {
            const n = dv.getUint32(off + 8);
            return latin1(data, off + 12, Math.max(0, n - 1));
        }
        if (type === 'mluc') {
            const n = dv.getUint32(off + 8);
            const len = dv.getUint32(off + 12 + 4);
            const start = dv.getUint32(off + 12 + 12);
            return utf16be(data, off + start, Math.min(len, size - start));
        }
    }
    return null;
}

function parseResolution(data) {
    if (!data || data.length < 16) return null;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    return { hDpi: dv.getUint32(0) / 65536, vDpi: dv.getUint32(8) / 65536 };
}

/**
 * Читает PSD/PSB. Возвращает:
 * { psb, version, width, height, channels, depth, colorMode, colorModeName, supported,
 *   resources, icc, resolution, xmp, layers, composite, compositeCompression }
 * layers — в порядке файла (нижний первым); группа стоит после своего содержимого,
 * у каждого слоя parent — индекс записи группы или -1.
 */
export async function readPsd(bytes) {
    if (!bytes || bytes.length < 26 || str4(bytes, 0) !== '8BPS') {
        throw new Error('Файл не похож на PSD/PSB (нет сигнатуры 8BPS)');
    }
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = dv.getUint16(4);
    if (version !== 1 && version !== 2) throw new Error(`Неизвестная версия PSD: ${version}`);
    const psb = version === 2;
    const channels = dv.getUint16(12);
    const height = dv.getUint32(14);
    const width = dv.getUint32(18);
    const depth = dv.getUint16(22);
    const colorMode = dv.getUint16(24);
    const supported = (colorMode === 3 || colorMode === 1) && (depth === 8 || depth === 16);

    const readLen = (p) => (psb ? Number(dv.getBigUint64(p)) : dv.getUint32(p));
    const lenSize = psb ? 8 : 4;

    let pos = 26;
    pos += 4 + dv.getUint32(pos); // режимы цвета
    const irLen = dv.getUint32(pos);
    pos += 4;
    const resources = parseResources(bytes.subarray(pos, pos + irLen));
    pos += irLen;

    const lmLen = readLen(pos);
    pos += lenSize;
    const lmEnd = pos + lmLen;

    const layers = [];
    if (lmLen > 0) {
        const liLen = readLen(pos);
        pos += lenSize;
        const liEnd = pos + liLen;
        if (liLen > 0) {
            let count = dv.getInt16(pos);
            pos += 2;
            count = Math.abs(count);
            const recs = [];
            for (let li = 0; li < count; li++) {
                const top = dv.getInt32(pos);
                const left = dv.getInt32(pos + 4);
                const bottom = dv.getInt32(pos + 8);
                const right = dv.getInt32(pos + 12);
                pos += 16;
                const nch = dv.getUint16(pos);
                pos += 2;
                const chans = [];
                for (let c = 0; c < nch; c++) {
                    chans.push({ id: dv.getInt16(pos), len: readLen(pos + 2) });
                    pos += 2 + lenSize;
                }
                // '8BIM', ключ режима, непрозрачность, обтравочная маска, флаги, заполнитель
                const blend = str4(bytes, pos + 4).trim(); // ключи вроде 'mul ' и 'div ' дополнены пробелом
                const opacity = bytes[pos + 8];
                const clipping = bytes[pos + 9];
                const flags = bytes[pos + 10];
                pos += 12;
                const extraLen = dv.getUint32(pos);
                pos += 4;
                const extraEnd = pos + extraLen;
                const maskLen = dv.getUint32(pos);
                const hasMask = maskLen > 0;
                pos += 4 + maskLen;
                const rangesLen = dv.getUint32(pos);
                pos += 4 + rangesLen;
                const nameLen = bytes[pos];
                let name = latin1(bytes, pos + 1, nameLen).replace(/\0+$/, '');
                const nameBlock = 1 + nameLen;
                pos += Math.ceil(nameBlock / 4) * 4;

                const rec = {
                    name, top, left, bottom, right, blend, opacity,
                    visible: !(flags & 2),
                    clipping: clipping !== 0,
                    hasMask,
                    kind: 'pixel',
                    divider: 0,
                    effects: false,
                    text: null,
                    smart: false,
                    chans,
                };
                // Дополнительные блоки слоя
                while (pos + 12 <= extraEnd && (str4(bytes, pos) === '8BIM' || str4(bytes, pos) === '8B64')) {
                    const key = str4(bytes, pos + 4);
                    const useLong = psb && PSB_LONG_KEYS.has(key);
                    const len = useLong ? Number(dv.getBigUint64(pos + 8)) : dv.getUint32(pos + 8);
                    const dataStart = pos + 8 + (useLong ? 8 : 4);
                    if (key === 'luni') {
                        const n = dv.getUint32(dataStart);
                        rec.name = utf16be(bytes, dataStart + 4, n * 2).replace(/\0+$/, '');
                    } else if (key === 'lsct' || key === 'lsdk') {
                        rec.divider = dv.getUint32(dataStart);
                    } else if (key === 'TySh') {
                        rec.kind = 'text';
                    } else if (key === 'SoLd' || key === 'PlLd' || key === 'SoLE') {
                        rec.smart = true;
                    } else if (key === 'lfx2' || key === 'lrFX') {
                        rec.effects = true;
                    }
                    let next = dataStart + len;
                    // Блоки выровнены по 4 байтам; проверяем, что дальше идёт сигнатура
                    const aligned = dataStart + Math.ceil(len / 4) * 4;
                    const sig = (p) => p + 4 <= bytes.length && (str4(bytes, p) === '8BIM' || str4(bytes, p) === '8B64');
                    next = sig(aligned) || aligned >= extraEnd ? aligned : (len % 2 && sig(dataStart + len + 1) ? dataStart + len + 1 : next);
                    pos = next;
                }
                pos = extraEnd;
                recs.push(rec);
            }

            // Данные каналов идут сразу после записей, в том же порядке
            let dataPos = pos;
            for (const rec of recs) {
                rec.dataStart = dataPos;
                for (const ch of rec.chans) {
                    ch.start = dataPos;
                    dataPos += ch.len;
                }
            }
            pos = liEnd;

            // Раскладываем записи в дерево групп по маркерам lsct.
            // В файле группа идёт так: маркер «конец» (divider 3), содержимое, маркер группы (1/2).
            const stack = [];
            const flat = [];
            for (const rec of recs) {
                if (rec.divider === 3) {
                    stack.push([]);
                    continue;
                }
                if (rec.divider === 1 || rec.divider === 2) {
                    const children = stack.pop() || [];
                    const groupIdx = flat.length;
                    for (const c of children) c.parent = groupIdx;
                    flat.push({
                        kind: 'group', name: rec.name, blend: rec.blend, opacity: rec.opacity,
                        visible: rec.visible, open: rec.divider === 1, parent: -1,
                        depth: stack.length, childCount: children.length, rgba: null,
                    });
                    continue;
                }
                rec.parent = -1;
                rec.depth = stack.length;
                if (stack.length) stack[stack.length - 1].push(rec);
                flat.push(rec);
            }
            // Группы, не закрытые в файле, — их содержимое остаётся без родителя
            while (stack.length) stack.pop();

            // Декодируем пиксели
            for (const rec of recs) {
                if (rec.divider) continue;
                if (rec.kind === 'group') continue;
                const w = Math.max(0, rec.right - rec.left);
                const h = Math.max(0, rec.bottom - rec.top);
                rec.w = w;
                rec.h = h;
                rec.rgba = new Uint8ClampedArray(w * h * 4);
                if (w && h) {
                    const hasAlpha = rec.chans.some((c) => c.id === -1);
                    for (const ch of rec.chans) {
                        if (ch.id < -1 || ch.len < 2) continue;
                        const plane = await decodeChannel(bytes, ch.start, ch.len, w, h, depth, psb);
                        const off = ch.id === -1 ? 3 : ch.id;
                        if (off < 0 || off > 3) continue;
                        for (let i = 0; i < w * h; i++) rec.rgba[i * 4 + off] = plane[i];
                    }
                    if (colorMode === 1) {
                        // серый: скопировать канал 0 во все каналы
                        for (let i = 0; i < w * h; i++) {
                            const g = rec.rgba[i * 4];
                            rec.rgba[i * 4 + 1] = g;
                            rec.rgba[i * 4 + 2] = g;
                        }
                    }
                    if (!hasAlpha) for (let i = 0; i < w * h; i++) rec.rgba[i * 4 + 3] = 255;
                }
                delete rec.chans;
            }
            layers.push(...flat);
        }
    }
    // Композит (секция данных изображения)
    let composite = null;
    let compositeCompression = null;
    let compositeError = null;
    const cPos = lmEnd;
    if (supported && cPos + 2 <= bytes.length) try {
        compositeCompression = (bytes[cPos] << 8) | bytes[cPos + 1];
        const planeCount = colorMode === 1 ? 1 : 3;
        const rgba = new Uint8ClampedArray(width * height * 4);
        const sizeLen = psb ? 4 : 2;
        let planes;
        if (compositeCompression === 1) {
            // Строки для всех каналов идут первыми
            const perChannel = height * sizeLen;
            const rowTable = cPos + 2;
            let dataStart = rowTable + perChannel * channels;
            planes = [];
            for (let c = 0; c < planeCount; c++) {
                const counts = new Uint32Array(height);
                for (let y = 0; y < height; y++) {
                    const p = rowTable + c * perChannel + y * sizeLen;
                    counts[y] = psb
                        ? ((bytes[p] << 24) | (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3]) >>> 0
                        : (bytes[p] << 8) | bytes[p + 1];
                }
                const chLen = counts.reduce((a, b) => a + b, 0);
                // Собираем канал в формате «сжатие + таблица строк + данные» и отдаём общему декодеру
                const body = new Uint8Array(2 + height * sizeLen + chLen);
                body[0] = 0; body[1] = 1;
                body.set(bytes.subarray(rowTable + c * perChannel, rowTable + (c + 1) * perChannel), 2);
                body.set(bytes.subarray(dataStart, dataStart + chLen), 2 + height * sizeLen);
                planes.push(await decodeChannel(body, 0, body.length, width, height, depth, psb));
                dataStart += chLen;
            }
        } else {
            planes = [];
            let p = cPos + 2;
            const per = width * height * (depth === 16 ? 2 : 1);
            for (let c = 0; c < planeCount; c++) {
                if (compositeCompression === 0) {
                    const body = new Uint8Array(2 + per);
                    body.set(bytes.subarray(p, p + per), 2);
                    planes.push(await decodeChannel(body, 0, body.length, width, height, depth, psb));
                    p += per;
                } else {
                    throw new Error('ZIP-композит PSD пока не поддерживается');
                }
            }
        }
        for (let i = 0; i < width * height; i++) {
            if (colorMode === 1) {
                const g = planes[0][i];
                rgba[i * 4] = rgba[i * 4 + 1] = rgba[i * 4 + 2] = g;
            } else {
                rgba[i * 4] = planes[0][i];
                rgba[i * 4 + 1] = planes[1][i];
                rgba[i * 4 + 2] = planes[2][i];
            }
            rgba[i * 4 + 3] = 255;
        }
        composite = rgba;
    } catch (e) {
        composite = null;
        compositeError = e.message;
    }

    const iccRes = resources.find((r) => r.id === 1039);
    const xmpRes = resources.find((r) => r.id === 1060);
    const resRes = resources.find((r) => r.id === 1005);
    return {
        psb,
        version,
        width,
        height,
        channels,
        depth,
        colorMode,
        colorModeName: COLOR_MODES[colorMode] || `Режим ${colorMode}`,
        supported,
        resources: resources.map((r) => ({ id: r.id, name: r.name, size: r.size })),
        icc: iccRes ? { size: iccRes.size, description: iccDescription(iccRes.data) } : null,
        resolution: resRes ? parseResolution(resRes.data) : null,
        xmpText: xmpRes ? new TextDecoder('utf-8').decode(xmpRes.data) : null,
        layers,
        composite,
        compositeCompression,
        compositeError,
    };
}
