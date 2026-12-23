/**
 * Чертёж КОМПАС-3D (.dft, версия 12, текстовые разделы в UTF-16):
 *   [300]/[310] — геометрия: LINES (x1 y1 x2 y2 …, затем строка атрибутов),
 *                 POINTS (x y), CIRCLES (cx cy r …), ARCS (cx cy r …, x1 y1 x2 y2, a1 a2).
 * Переводим геометрию в DXF и добавляем размеры: габариты листа детали и диаметры/радиусы.
 */
import { DxfWriter } from './dxfWriter';

export interface KompasDftGeometry {
    lines: { x1: number; y1: number; x2: number; y2: number; layer: string }[];
    points: { x: number; y: number; layer: string }[];
    circles: { cx: number; cy: number; r: number; layer: string }[];
    arcs: { cx: number; cy: number; r: number; a1: number; a2: number; layer: string }[];
}

/** Признак файла: в начале UTF-16 строка «Kad» (заголовок KOMPAS). */
export function isKompasDft(buffer: ArrayBuffer): boolean {
    const u8 = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 64));
    if (u8[0] !== 0xff || u8[1] !== 0xfe) return false;
    const head = new TextDecoder('utf-16le').decode(u8.subarray(2));
    return head.includes('Kad');
}

function decodeText(buffer: ArrayBuffer): string[] {
    const u8 = new Uint8Array(buffer);
    return new TextDecoder('utf-16le').decode(u8.subarray(2)).replace(/\r/g, '').split('\n');
}

const nums = (s: string | undefined): number[] =>
    (s ?? '').trim().split(/\s+/).map(Number).filter((v) => Number.isFinite(v));

/** Разбор одного раздела геометрии (начиная со строки «[NNN]»). */
function parseSection(lines: string[], start: number, layer: string, out: KompasDftGeometry): void {
    let i = start + 1;
    const next = () => lines[i++] ?? '';
    const end = () => {
        // ближайший следующий раздел [NNN]
        let j = i;
        while (j < lines.length && !/^\[\d+\]$/.test(lines[j])) j++;
        return j;
    };
    const stop = end();
    while (i < stop) {
        const tag = next().trim();
        if (tag === 'LINES') {
            const n = parseInt(next(), 10) || 0;
            for (let k = 0; k < n && i < stop; k++) {
                const v = nums(next());
                next(); // строка атрибутов
                if (v.length >= 4) out.lines.push({ x1: v[0], y1: v[1], x2: v[2], y2: v[3], layer });
            }
        } else if (tag === 'POINTS') {
            const n = parseInt(next(), 10) || 0;
            for (let k = 0; k < n && i < stop; k++) {
                const v = nums(next());
                if (v.length >= 2) out.points.push({ x: v[0], y: v[1], layer });
            }
        } else if (tag === 'CIRCLES') {
            const n = parseInt(next(), 10) || 0;
            for (let k = 0; k < n && i < stop; k++) {
                const v = nums(next());
                if (v.length >= 3) out.circles.push({ cx: v[0], cy: v[1], r: v[2], layer });
            }
        } else if (tag === 'ARCS') {
            const n = parseInt(next(), 10) || 0;
            for (let k = 0; k < n && i < stop; k++) {
                const h = nums(next());
                next(); // концы дуги
                const ang = nums(next());
                if (h.length >= 3 && ang.length >= 2) {
                    out.arcs.push({ cx: h[0], cy: h[1], r: h[2], a1: ang[0], a2: ang[1], layer });
                }
            }
        }
    }
}

export function parseKompasDft(buffer: ArrayBuffer): KompasDftGeometry {
    const lines = decodeText(buffer);
    const out: KompasDftGeometry = { lines: [], points: [], circles: [], arcs: [] };
    lines.forEach((l, idx) => {
        const m = l.trim().match(/^\[(\d+)\]$/);
        if (!m) return;
        if (m[1] === '300') parseSection(lines, idx, 'КОНТУР', out);
        if (m[1] === '310') parseSection(lines, idx, 'ПОДСКАЗКИ', out);
    });
    return out;
}

/** DXF с геометрией и размерами (мм). */
export function kompasDftToDxf(buffer: ArrayBuffer): Blob {
    const g = parseKompasDft(buffer);
    const w = new DxfWriter();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    const grow = (x: number, y: number) => {
        minX = Math.min(minX, x); minY = Math.min(minY, y);
        maxX = Math.max(maxX, x); maxY = Math.max(maxY, y);
    };
    for (const l of g.lines) {
        w.line(l.layer, l.x1, l.y1, l.x2, l.y2);
        grow(l.x1, l.y1); grow(l.x2, l.y2);
    }
    for (const p of g.points) { w.point(p.layer, p.x, p.y); grow(p.x, p.y); }
    for (const c of g.circles) {
        w.circle(c.layer, c.cx, c.cy, c.r);
        grow(c.cx - c.r, c.cy - c.r); grow(c.cx + c.r, c.cy + c.r);
    }
    for (const a of g.arcs) {
        w.arc(a.layer, a.cx, a.cy, a.r, a.a1, a.a2);
        grow(a.cx - a.r, a.cy - a.r); grow(a.cx + a.r, a.cy + a.r);
    }
    if (minX !== Infinity) {
        const W = maxX - minX, H = maxY - minY;
        const off = Math.max(W, H) * 0.06 + 4;
        const t = Math.max(W, H) * 0.02 + 2;
        // габариты: горизонтальный размер снизу, вертикальный справа
        w.line('РАЗМЕРЫ', minX, minY - off, maxX, minY - off);
        w.line('РАЗМЕРЫ', minX, minY - off - t, minX, minY - off + t);
        w.line('РАЗМЕРЫ', maxX, minY - off - t, maxX, minY - off + t);
        w.text('РАЗМЕРЫ', (minX + maxX) / 2 - t * 2, minY - off - t * 3, t * 1.5, `${W.toFixed(1)}`);
        w.line('РАЗМЕРЫ', maxX + off, minY, maxX + off, maxY);
        w.line('РАЗМЕРЫ', maxX + off - t, minY, maxX + off + t, minY);
        w.line('РАЗМЕРЫ', maxX + off - t, maxY, maxX + off + t, maxY);
        w.text('РАЗМЕРЫ', maxX + off + t, (minY + maxY) / 2, t * 1.5, `${H.toFixed(1)}`);
    }
    for (const c of g.circles) {
        w.text('РАЗМЕРЫ', c.cx + c.r + 1, c.cy, Math.max(c.r * 0.6, 1.5), `Ø${(2 * c.r).toFixed(1)}`);
    }
    for (const a of g.arcs) {
        const mid = ((a.a1 + a.a2) / 2) * Math.PI / 180;
        w.text('РАЗМЕРЫ', a.cx + Math.cos(mid) * (a.r + 1), a.cy + Math.sin(mid) * (a.r + 1), Math.max(a.r * 0.6, 1.5), `R${a.r.toFixed(1)}`);
    }
    return new Blob([w.toString()], { type: 'text/plain;charset=utf-8' });
}
