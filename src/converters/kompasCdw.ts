/**
 * Чертёж КОМПАС-3D (.cdw) → DXF. Геометрию разбирает читатель turovnikoff/kompas-3d-viewer
 * (drawing.js, MIT-лицензия автора; разрешение на использование и изменение получено через Issues).
 * Здесь только перевод сущностей читателя в DXF.
 */
import { parseDrawing, type KompasEntity } from '../lib/kompas/drawing';
import { DxfWriter } from './dxfWriter';

export interface KompasCdwResult {
    blob: Blob;
    count: number;
}

export function kompasCdwToDxf(buffer: ArrayBuffer): KompasCdwResult {
    const drawing = parseDrawing(buffer);
    const w = new DxfWriter();
    let count = 0;
    for (const e of drawing.entities as KompasEntity[]) {
        if (e.t === 'line') {
            w.line(e.st ? 'ОСЕВЫЕ' : 'КОНТУР', e.x1, e.y1, e.x2, e.y2);
            count++;
        } else if (e.t === 'ellipse') {
            const layer = 'КОНТУР';
            if (Math.abs(e.a - e.b) < 1e-6) {
                // окружность или дуга: P(t) = C + a·cos t·u + a·sin t·v, угол точки = угол(u) + t
                const base = Math.atan2(e.uy, e.ux);
                const deg = (r: number) => (r * 180) / Math.PI;
                const full = Math.abs(e.t1 - e.t0 - 2 * Math.PI) < 1e-6;
                if (full) w.circle(layer, e.cx, e.cy, e.a);
                else w.arc(layer, e.cx, e.cy, e.a, deg(base + e.t0) % 360, deg(base + e.t1) % 360);
            } else {
                // эллипс: ломаная из точек
                const pts: { x: number; y: number }[] = [];
                const n = Math.max(16, Math.ceil(Math.abs(e.t1 - e.t0) * 16));
                for (let i = 0; i <= n; i++) {
                    const t = e.t0 + ((e.t1 - e.t0) * i) / n;
                    const c = Math.cos(t), s = Math.sin(t);
                    pts.push({ x: e.cx + e.a * c * e.ux + e.b * s * e.vx, y: e.cy + e.a * c * e.uy + e.b * s * e.vy });
                }
                w.polyline(layer, pts, false);
            }
            count++;
        } else if (e.t === 'text' && e.text) {
            w.text('НАДПИСИ', e.x, e.y, Math.max(e.h, 1), e.text);
            count++;
        }
    }
    return { blob: new Blob([w.toString()], { type: 'text/plain;charset=utf-8' }), count };
}
