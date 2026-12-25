/**
 * КОМПАС .cdw → EMF (Enhanced Metafile). ЧАСТИЧНЫЙ конвертер.
 *
 * Берёт то, что читатель чертежа (drawing.js) действительно распознаёт: отрезки, окружности и дуги
 * (как полилинии), надписи. Штриховка, размерные линии и часть надписей в .cdw без EMF пока не
 * распознаются, поэтому в результат они не попадают. Для полного листа используйте экспорт
 * «Файл → Сохранить как → Enhanced Metafile» в КОМПАС-3D.
 *
 * Единицы EMF: 1 единица = 0.01 мм (логические координаты, без мировых преобразований).
 */
import { parseDrawing, type KompasEntity } from '../lib/kompas/drawing';

const SCALE = 100;      // мм → логические единицы (0.01 мм)
const SHEET_H = 594;    // высота листа по умолчанию (А1); декодер отдаёт Y снизу вверх, EMF — сверху вниз
const ARC_STEPS = 48;   // шагов полилинии на окружность

export interface CdwEmfResult {
    emf: Blob;
    lines: number;
    texts: number;
    ellipses: number;
    partial: true;
}

class Emf {
    private chunks: Uint8Array[] = [];
    private size = 0;
    private records = 0;
    private nextHandle = 1;

    private push(type: number, body: Uint8Array): void {
        const total = 8 + body.length;
        const rec = new Uint8Array(total);
        const dv = new DataView(rec.buffer);
        dv.setUint32(0, type, true);
        dv.setUint32(4, total, true);
        rec.set(body, 8);
        this.chunks.push(rec);
        this.size += total;
        this.records++;
    }

    private static i32(...vals: number[]): Uint8Array {
        const b = new Uint8Array(vals.length * 4);
        const dv = new DataView(b.buffer);
        vals.forEach((v, i) => dv.setInt32(i * 4, Math.round(v), true));
        return b;
    }

    private static u32(...vals: number[]): Uint8Array {
        const b = new Uint8Array(vals.length * 4);
        const dv = new DataView(b.buffer);
        vals.forEach((v, i) => dv.setUint32(i * 4, v >>> 0, true));
        return b;
    }

    private static cat(...parts: Uint8Array[]): Uint8Array {
        const n = parts.reduce((s, p) => s + p.length, 0);
        const out = new Uint8Array(n);
        let o = 0;
        for (const p of parts) { out.set(p, o); o += p.length; }
        return out;
    }

    createPen(width: number, color: number): number {
        const h = this.nextHandle++;
        // LogPen: style(u32) width(POINTL) color(COLORREF)
        this.push(38, Emf.cat(Emf.u32(h, 0 /* PS_SOLID */), Emf.i32(width, 0), Emf.u32(color)));
        return h;
    }

    createFont(heightUnits: number): number {
        const h = this.nextHandle++;
        const logfont = new Uint8Array(92);
        const dv = new DataView(logfont.buffer);
        dv.setInt32(0, -Math.max(1, Math.round(heightUnits)), true); // lfHeight (отрицательная = высота символа)
        dv.setInt32(16, 400, true);                                   // lfWeight: normal
        const face = 'Arial';
        for (let i = 0; i < face.length; i++) dv.setUint16(28 + 2 * i, face.charCodeAt(i), true);
        this.push(82, Emf.cat(Emf.u32(h), logfont));
        return h;
    }

    select(handle: number): void {
        this.push(37, Emf.u32(handle));
    }

    moveTo(x: number, y: number): void {
        this.push(27, Emf.i32(x, y));
    }

    lineTo(x: number, y: number): void {
        this.push(54, Emf.i32(x, y));
    }

    /** Текст: EXTTEXTOUTW с одной строкой UTF-16 (ссылка — левый нижний угол). */
    textOut(x: number, y: number, text: string): void {
        const n = text.length;
        const strBytes = new Uint8Array(Math.ceil((2 * n) / 4) * 4);
        const sdv = new DataView(strBytes.buffer);
        for (let i = 0; i < n; i++) sdv.setUint16(2 * i, text.charCodeAt(i), true);
        // тело: Bounds(16) GraphicsMode(4) exScale(4) eyScale(4) EMRTEXT(40) → строка с offset 76 от начала записи
        const head = new Uint8Array(76 - 8);
        const hdv = new DataView(head.buffer);
        // Bounds: пустые границы
        hdv.setInt32(0, 0, true); hdv.setInt32(4, 0, true); hdv.setInt32(8, -1, true); hdv.setInt32(12, -1, true);
        hdv.setUint32(16, 1, true);                      // iGraphicsMode GM_COMPATIBLE
        hdv.setFloat32(20, 1, true);                     // exScale
        hdv.setFloat32(24, 1, true);                     // eyScale
        hdv.setInt32(28, Math.round(x), true);           // reference x
        hdv.setInt32(32, Math.round(y), true);           // reference y
        hdv.setUint32(36, n, true);                      // chars
        hdv.setUint32(40, 76, true);                     // offString (от начала записи)
        hdv.setUint32(44, 0, true);                      // options
        hdv.setInt32(48, 0, true); hdv.setInt32(52, 0, true); hdv.setInt32(56, 0, true); hdv.setInt32(60, 0, true); // rect
        hdv.setUint32(64, 0, true);                      // offDx
        this.push(84, Emf.cat(head, strBytes));
    }

    finish(bl: number, bt: number, br: number, bb: number): Blob {
        this.push(14, Emf.u32(0, 0, 0)); // EOF (с полем смещения палитры)
        const total = 88 + this.size;
        const hdr = new Uint8Array(88);
        const dv = new DataView(hdr.buffer);
        dv.setUint32(0, 1, true);                 // EMR_HEADER
        dv.setUint32(4, 88, true);
        dv.setInt32(8, bl, true); dv.setInt32(12, bt, true); dv.setInt32(16, br, true); dv.setInt32(20, bb, true); // Bounds (device)
        dv.setInt32(24, bl, true); dv.setInt32(28, bt, true); dv.setInt32(32, br, true); dv.setInt32(36, bb, true); // Frame (0.01 мм)
        dv.setUint32(40, 0x464d4520, true);       // ' EMF'
        dv.setUint32(44, 0x10000, true);          // version
        dv.setUint32(48, total, true);            // bytes
        dv.setUint32(52, this.records + 1, true); // records (включая заголовок)
        dv.setUint16(56, this.nextHandle, true);  // handles
        dv.setUint16(58, 0, true);
        dv.setUint32(60, 0, true); dv.setUint32(64, 0, true); // description
        dv.setUint32(68, 0, true);                // palette entries
        dv.setInt32(72, 1, true); dv.setInt32(76, 1, true);   // szlDevice (px)
        dv.setInt32(80, 1, true); dv.setInt32(84, 1, true);   // szlMillimeters
        return new Blob([hdr, ...this.chunks] as BlobPart[], { type: 'image/emf' });
    }
}

export function kompasCdwToEmf(buffer: ArrayBuffer): CdwEmfResult {
    const drawing = parseDrawing(buffer);
    const entities = drawing.entities as KompasEntity[];
    const flip = (y: number) => SHEET_H - y;

    // границы (логические единицы) по всем сущностям
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const grow = (x: number, y: number) => {
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    };
    for (const e of entities) {
        if (e.t === 'line') { grow(e.x1, flip(e.y1)); grow(e.x2, flip(e.y2)); }
        else if (e.t === 'text') grow(e.x, flip(e.y));
        else if (e.t === 'ellipse') { grow(e.cx - e.a, flip(e.cy) - e.b); grow(e.cx + e.a, flip(e.cy) + e.b); }
    }
    if (!Number.isFinite(minX)) throw new Error('В .cdw не найдено ни одного распознанного объекта');

    const emf = new Emf();
    const penMain = emf.createPen(60, 0x000000);  // основная линия ~0.6 мм
    const penThin = emf.createPen(18, 0x000000);  // тонкая ~0.18 мм
    const penAxis = emf.createPen(18, 0x000000);

    let lines = 0, texts = 0, ellipses = 0;
    let curPen = 0;
    const pick = (st: number | undefined) => {
        const want = st === 1 ? penThin : st === 2 ? penAxis : penMain;
        if (want !== curPen) { emf.select(want); curPen = want; }
    };

    for (const e of entities) {
        if (e.t === 'line') {
            pick(e.st);
            emf.moveTo(e.x1 * SCALE, flip(e.y1) * SCALE);
            emf.lineTo(e.x2 * SCALE, flip(e.y2) * SCALE);
            lines++;
        } else if (e.t === 'ellipse') {
            pick(0);
            const span = e.t1 - e.t0;
            const n = Math.max(8, Math.min(ARC_STEPS, Math.ceil(ARC_STEPS * span / (2 * Math.PI))));
            for (let i = 0; i <= n; i++) {
                const a = e.t0 + (span * i) / n;
                const cx = Math.cos(a) * e.a, cy = Math.sin(a) * e.b;
                const x = e.cx + cx * e.ux + cy * e.vx, y = flip(e.cy + cx * e.uy + cy * e.vy);
                if (i === 0) emf.moveTo(x * SCALE, y * SCALE); else emf.lineTo(x * SCALE, y * SCALE);
            }
            ellipses++;
        } else if (e.t === 'text') {
            const h = Math.max(0.5, e.h || 3.5);
            const font = emf.createFont(h * SCALE);
            emf.select(font);
            emf.textOut(e.x * SCALE, flip(e.y) * SCALE, e.text);
            emf.select(penMain); curPen = penMain;
            texts++;
        }
    }

    const blob = emf.finish(
        Math.floor(minX * SCALE), Math.floor(minY * SCALE),
        Math.ceil(maxX * SCALE), Math.ceil(maxY * SCALE),
    );
    return { emf: blob, lines, texts, ellipses, partial: true };
}
