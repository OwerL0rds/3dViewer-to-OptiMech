/**
 * Минимальный писатель ASCII DXF (R2000): слои, линии, полилинии (с bulge),
 * окружности, дуги, точки, 3D-грани и текст. Нужен конвертерам «экзотических»
 * форматов, чтобы их результат открывался штатным просмотрщиком DXF
 * (вместе с линейкой и привязками).
 */

export class DxfWriter {
    private body: string[] = [];
    private layers = new Set<string>(['0']);

    private push(code: number, value: string | number): void {
        this.body.push(String(code), typeof value === 'number' ? fmt(value) : value);
    }

    private ensureLayer(name: string): string {
        const layer = name || '0';
        this.layers.add(layer);
        return layer;
    }

    line(layer: string, x1: number, y1: number, x2: number, y2: number): void {
        this.body.push('0', 'LINE');
        this.push(8, this.ensureLayer(layer));
        this.push(10, x1);
        this.push(20, y1);
        this.push(11, x2);
        this.push(21, y2);
    }

    /** Полилиния: points — вершины, bulges — необязательные bulge для каждой вершины. */
    polyline(layer: string, points: { x: number; y: number; bulge?: number }[], closed = false): void {
        if (points.length < 2) return;
        this.body.push('0', 'LWPOLYLINE');
        this.push(8, this.ensureLayer(layer));
        this.push(90, points.length);
        this.push(70, closed ? 1 : 0);
        for (const p of points) {
            this.push(10, p.x);
            this.push(20, p.y);
            if (p.bulge) this.push(42, p.bulge);
        }
    }

    circle(layer: string, cx: number, cy: number, r: number): void {
        this.body.push('0', 'CIRCLE');
        this.push(8, this.ensureLayer(layer));
        this.push(10, cx);
        this.push(20, cy);
        this.push(40, r);
    }

    /** Дуга: углы в градусах, против часовой стрелки (как в DXF). */
    arc(layer: string, cx: number, cy: number, r: number, startDeg: number, endDeg: number): void {
        this.body.push('0', 'ARC');
        this.push(8, this.ensureLayer(layer));
        this.push(10, cx);
        this.push(20, cy);
        this.push(40, r);
        this.push(50, startDeg);
        this.push(51, endDeg);
    }

    point(layer: string, x: number, y: number): void {
        this.body.push('0', 'POINT');
        this.push(8, this.ensureLayer(layer));
        this.push(10, x);
        this.push(20, y);
    }

    /** Четырёхугольник SOLID / 3DFACE: порядок вершин 1-2-4-3 для SOLID (как в DXF). */
    quad(layer: string, p: { x: number; y: number }[], face3d = false): void {
        const [a, b, c, d] = p.length >= 4 ? p : [p[0], p[1], p[2] ?? p[1], p[2] ?? p[1]];
        this.body.push('0', face3d ? '3DFACE' : 'SOLID');
        this.push(8, this.ensureLayer(layer));
        this.push(10, a.x);
        this.push(20, a.y);
        this.push(11, b.x);
        this.push(21, b.y);
        this.push(12, face3d ? c.x : c.x);
        this.push(22, face3d ? c.y : c.y);
        this.push(13, d.x);
        this.push(23, d.y);
    }

    text(layer: string, x: number, y: number, height: number, text: string): void {
        this.body.push('0', 'TEXT');
        this.push(8, this.ensureLayer(layer));
        this.push(10, x);
        this.push(20, y);
        this.push(40, height);
        this.push(1, text.replace(/[\r\n]+/g, ' '));
    }

    toString(): string {
        const out: string[] = [];
        const put = (code: number | string, value: string | number) => out.push(String(code), String(value));
        put(0, 'SECTION');
        put(2, 'HEADER');
        put(9, '$ACADVER');
        put(1, 'AC1015');
        put(9, '$INSUNITS');
        put(70, 4);
        put(0, 'ENDSEC');
        put(0, 'SECTION');
        put(2, 'TABLES');
        put(0, 'TABLE');
        put(2, 'LAYER');
        put(70, this.layers.size);
        for (const name of this.layers) {
            put(0, 'LAYER');
            put(2, name);
            put(70, 0);
            put(62, 7);
            put(6, 'CONTINUOUS');
        }
        put(0, 'ENDTAB');
        put(0, 'ENDSEC');
        put(0, 'SECTION');
        put(2, 'BLOCKS');
        put(0, 'ENDSEC');
        put(0, 'SECTION');
        put(2, 'ENTITIES');
        for (const line of this.body) out.push(line); // без spread: большие чертежи не должны переполнять стек
        put(0, 'ENDSEC');
        put(0, 'EOF');
        return out.join('\n') + '\n';
    }
}

function fmt(v: number): string {
    if (!Number.isFinite(v)) return '0';
    return String(Math.round(v * 1e8) / 1e8);
}
