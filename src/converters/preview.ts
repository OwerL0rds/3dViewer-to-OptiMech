/**
 * Поиск встроенных превью-изображений в бинарных файлах.
 *
 * Многие проприетарные форматы (SolidWorks, Inventor, Solid Edge, CATIA, SketchUp,
 * MicroStation и др.) хранят внутри файла картинку-превью (PNG, JPEG или BMP).
 * Их геометрия закрыта, но превью можно показать. Это честный режим «только превью»:
 * полноценной модели или чертежа такой просмотр не даёт.
 */

export interface EmbeddedImage {
    kind: 'png' | 'jpeg' | 'bmp';
    blob: Blob;
    bytes: number;
}

const MAX_CANDIDATES = 40;

function u32le(b: Uint8Array, p: number): number {
    return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16) | (b[p + 3] << 24)) >>> 0;
}

function u32be(b: Uint8Array, p: number): number {
    return ((b[p] << 24) | (b[p + 1] << 16) | (b[p + 2] << 8) | b[p + 3]) >>> 0;
}

/** Длина PNG по цепочке чанков (до IEND), 0 — если структура нарушена. */
function pngLength(b: Uint8Array, start: number): number {
    let p = start + 8;
    for (let guard = 0; guard < 100000 && p + 12 <= b.length; guard++) {
        const len = u32be(b, p);
        if (len > b.length) return 0;
        const type = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7]);
        if (!/^[A-Za-z]{4}$/.test(type)) return 0;
        if (type === 'IEND') return p + 12 - start;
        p += 12 + len;
    }
    return 0;
}

/** Длина JPEG до маркера EOI (FFD9). */
function jpegLength(b: Uint8Array, start: number): number {
    for (let p = start + 3; p + 1 < b.length; p++) {
        if (b[p] === 0xff && b[p + 1] === 0xd9) return p + 2 - start;
    }
    return 0;
}

/** Проверка заголовка BMP: размер файла и параметры DIB-заголовка должны быть правдоподобны. */
function bmpLength(b: Uint8Array, start: number): number {
    if (start + 54 > b.length) return 0;
    const fileSize = u32le(b, start + 2);
    const dibSize = u32le(b, start + 14);
    const width = (b[start + 18] | (b[start + 19] << 8) | (b[start + 20] << 16) | (b[start + 21] << 24)) | 0;
    const height = (b[start + 22] | (b[start + 23] << 8) | (b[start + 24] << 16) | (b[start + 25] << 24)) | 0;
    const planes = b[start + 26] | (b[start + 27] << 8);
    const bpp = b[start + 28] | (b[start + 29] << 8);
    if (![12, 16, 40, 52, 56, 64, 108, 124].includes(dibSize)) return 0;
    if (planes !== 1 || ![1, 4, 8, 16, 24, 32].includes(bpp)) return 0;
    if (Math.abs(width) < 16 || Math.abs(height) < 16 || Math.abs(width) > 20000 || Math.abs(height) > 20000) return 0;
    if (fileSize < 54 || start + fileSize > b.length) return 0;
    return fileSize;
}

/** Все кандидаты-изображения в файле (до MAX_CANDIDATES), без проверки декодирования. */
export function findEmbeddedImageRanges(bytes: Uint8Array): { kind: EmbeddedImage['kind']; start: number; length: number }[] {
    const found: { kind: EmbeddedImage['kind']; start: number; length: number }[] = [];
    const n = bytes.length;
    for (let p = 0; p < n - 8 && found.length < MAX_CANDIDATES * 4; p++) {
        const c = bytes[p];
        if (c === 0x89 && bytes[p + 1] === 0x50 && bytes[p + 2] === 0x4e && bytes[p + 3] === 0x47) {
            const len = pngLength(bytes, p);
            if (len > 0) {
                found.push({ kind: 'png', start: p, length: len });
                p += len - 1;
            }
        } else if (c === 0xff && bytes[p + 1] === 0xd8 && bytes[p + 2] === 0xff) {
            const len = jpegLength(bytes, p);
            if (len > 0) {
                found.push({ kind: 'jpeg', start: p, length: len });
                p += len - 1;
            }
        } else if (c === 0x42 && bytes[p + 1] === 0x4d) {
            const len = bmpLength(bytes, p);
            if (len > 0) {
                found.push({ kind: 'bmp', start: p, length: len });
                p += len - 1;
            }
        }
    }
    return found;
}

const MIME: Record<EmbeddedImage['kind'], string> = { png: 'image/png', jpeg: 'image/jpeg', bmp: 'image/bmp' };

/** Крупнейшие встроенные изображения (по размеру). Декодирование проверяет вызывающий код. */
export function extractEmbeddedImages(buffer: ArrayBuffer): EmbeddedImage[] {
    const bytes = new Uint8Array(buffer);
    return findEmbeddedImageRanges(bytes)
        .sort((a, b) => b.length - a.length)
        .slice(0, MAX_CANDIDATES)
        .map((r) => ({
            kind: r.kind,
            bytes: r.length,
            blob: new Blob([bytes.subarray(r.start, r.start + r.length)], { type: MIME[r.kind] }),
        }));
}

/** Выбирает крупнейшее изображение, которое браузер действительно декодирует. */
export async function pickLargestDecodable(images: EmbeddedImage[]): Promise<{ image: EmbeddedImage; url: string; width: number; height: number } | null> {
    for (const image of images) {
        const url = URL.createObjectURL(image.blob);
        const ok = await new Promise<{ width: number; height: number } | null>((resolve) => {
            const img = new Image();
            img.onload = () => resolve({ width: img.naturalWidth, height: img.naturalHeight });
            img.onerror = () => resolve(null);
            img.src = url;
        });
        if (ok && ok.width >= 16 && ok.height >= 16) return { image, url, ...ok };
        URL.revokeObjectURL(url);
    }
    return null;
}
