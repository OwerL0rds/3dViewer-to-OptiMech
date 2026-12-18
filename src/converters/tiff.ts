/**
 * TIFF → PNG средствами браузера (через UTIF.js, MIT). Браузер сам TIFF не показывает.
 * Открывается первая страница (IFD) многостраничного файла.
 */
import UTIF from 'utif';

export interface TiffResult {
    blob: Blob;
    width: number;
    height: number;
    pages: number;
}

export async function tiffToPng(buffer: ArrayBuffer): Promise<TiffResult> {
    const ifds = UTIF.decode(buffer);
    if (!ifds.length) throw new Error('Не удалось прочитать TIFF: в файле нет изображений');
    const first = ifds[0];
    UTIF.decodeImage(buffer, first, ifds);
    const rgba = UTIF.toRGBA8(first);
    const width = first.width;
    const height = first.height;
    if (!width || !height) throw new Error('TIFF: некорректные размеры изображения');
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Браузер не смог создать канвас для TIFF');
    const data = new ImageData(new Uint8ClampedArray(rgba), width, height);
    ctx.putImageData(data, 0, 0);
    const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Не удалось сохранить PNG'))), 'image/png'),
    );
    return { blob, width, height, pages: ifds.length };
}
