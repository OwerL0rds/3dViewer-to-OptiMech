/**
 * Встроенное превью из OLE-контейнеров (Inventor .ipt/.iam, SolidWorks, Solid Edge, CATIA и др.).
 * Такие файлы — составные документы OLE/CFB. В потоке SummaryInformation лежит свойство
 * «thumbnail» (PID 0x11, VT_CF): миниатюра в формате DIB, BMP, PNG или JPEG.
 * Геометрию этим не открыть: только картинка. Всё выполняется в браузере.
 */
import { find, parse } from 'cfb';

export interface OleThumbnail {
    blob: Blob;
    mime: string;
    /** Имя потока, из которого взято превью */
    source: string;
}

const VT_CF = 0x47;
const PID_THUMBNAIL = 0x11;
const CF_DIB = 8;
const CF_DIBV5 = 17;

const u32 = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const i32 = (b: Uint8Array, o: number) => u32(b, o) | 0;

/** Оборачивает DIB (без файлового заголовка) в BMP, чтобы браузер мог его показать. */
function dibToBmp(dib: Uint8Array): Uint8Array | null {
    if (dib.length < 40) return null;
    const biSize = u32(dib, 0);
    if (biSize < 12 || biSize > dib.length) return null;
    const bpp = dib[14] | (dib[15] << 8);
    const compression = u32(dib, 16);
    let colorsUsed = u32(dib, 32);
    if (biSize === 12) {
        // BITMAPCOREHEADER: палитра из 3-байтных записей
        colorsUsed = bpp <= 8 ? 1 << bpp : 0;
    }
    let palette = colorsUsed * (biSize === 12 ? 3 : 4);
    if (compression === 3 && biSize === 40) palette += 12; // BI_BITFIELDS
    const offBits = 14 + biSize + palette;
    const out = new Uint8Array(14 + dib.length);
    out[0] = 0x42; // 'B'
    out[1] = 0x4d; // 'M'
    const size = out.length;
    out[2] = size & 0xff; out[3] = (size >>> 8) & 0xff; out[4] = (size >>> 16) & 0xff; out[5] = size >>> 24;
    out[10] = offBits & 0xff; out[11] = (offBits >>> 8) & 0xff; out[12] = (offBits >>> 16) & 0xff; out[13] = offBits >>> 24;
    out.set(dib, 14);
    return out;
}

/** Разбирает свойство VT_CF из набора свойств и возвращает байты картинки. */
function clipboardPayload(bytes: Uint8Array): { format: number; data: Uint8Array } | null {
    if (bytes.length < 12) return null;
    const type = u32(bytes, 0);
    if (type !== VT_CF) return null;
    const size = u32(bytes, 4); // cbSize: длина тега формата и данных
    const tag = i32(bytes, 8);
    let pos = 12;
    let format = 0;
    if (tag === -1) {
        format = u32(bytes, 12);
        pos = 16;
    } else {
        format = tag;
    }
    const end = Math.min(bytes.length, 8 + size);
    if (end <= pos) return null;
    return { format, data: bytes.subarray(pos, end) };
}

function sniff(data: Uint8Array): { mime: string; bytes: Uint8Array } | null {
    if (data.length < 8) return null;
    if (data[0] === 0x42 && data[1] === 0x4d) return { mime: 'image/bmp', bytes: data };
    if (data[0] === 0x89 && data[1] === 0x50 && data[2] === 0x4e && data[3] === 0x47) {
        return { mime: 'image/png', bytes: data };
    }
    if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { mime: 'image/jpeg', bytes: data };
    return null;
}

/** Ищет миниатюру в SummaryInformation. Возвращает null, если её нет. */
export function extractOleThumbnail(buffer: ArrayBuffer): OleThumbnail | null {
    let container;
    try {
        container = parse(new Uint8Array(buffer));
    } catch {
        return null;
    }
    const entry = find(container, '/\u0005SummaryInformation') ?? find(container, '/\u0005DocumentSummaryInformation');
    if (!entry?.content) return null;
    const stream = new Uint8Array(entry.content as ArrayLike<number>);
    if (stream.length < 48) return null;

    // Заголовок набора свойств: 28 байт, затем FMTID+offset для каждого набора
    const sectionCount = u32(stream, 24);
    for (let s = 0; s < Math.min(sectionCount, 4); s++) {
        const sectionOffset = u32(stream, 28 + s * 20 + 16);
        if (sectionOffset + 8 > stream.length) continue;
        const propCount = u32(stream, sectionOffset + 4);
        for (let p = 0; p < Math.min(propCount, 256); p++) {
            const rec = sectionOffset + 8 + p * 8;
            if (rec + 8 > stream.length) break;
            if (u32(stream, rec) !== PID_THUMBNAIL) continue;
            const valueOffset = sectionOffset + u32(stream, rec + 4);
            if (valueOffset + 12 > stream.length) continue;
            const payload = clipboardPayload(stream.subarray(valueOffset));
            if (!payload) continue;
            if (payload.format === CF_DIB || payload.format === CF_DIBV5 || payload.format === 0) {
                const sniffed = sniff(payload.data);
                if (sniffed) {
                    return { blob: new Blob([sniffed.bytes as BlobPart], { type: sniffed.mime }), mime: sniffed.mime, source: entry.name };
                }
                const bmp = dibToBmp(payload.data);
                if (bmp) return { blob: new Blob([bmp as BlobPart], { type: 'image/bmp' }), mime: 'image/bmp', source: entry.name };
            } else {
                const sniffed = sniff(payload.data);
                if (sniffed) {
                    return { blob: new Blob([sniffed.bytes as BlobPart], { type: sniffed.mime }), mime: sniffed.mime, source: entry.name };
                }
            }
        }
    }
    return null;
}
