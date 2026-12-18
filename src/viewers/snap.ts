/**
 * Привязки (object snap) для 2D-чертежей. Чистая логика без DOM:
 *  - индекс геометрии, собранный из разобранного DXF (с блоками и вставками);
 *  - пространственная сетка для быстрых запросов у курсора;
 *  - разрешение привязки: пересечение, конечная точка, середина, центр, квадрант,
 *    точка (POINT), вставка текста, нормаль, касательная, ближайшая точка на объекте,
 *    а также ортогональный и полярный режимы и сетка.
 */

export type SnapKind =
    | 'int'
    | 'end'
    | 'mid'
    | 'center'
    | 'quad'
    | 'node'
    | 'ins'
    | 'perp'
    | 'tan'
    | 'near'
    | 'grid';

/** Порядок приоритета точечных привязок (как в AutoCAD: пересечение и вершины — раньше). */
export const SNAP_ORDER: SnapKind[] = ['int', 'end', 'mid', 'center', 'quad', 'node', 'ins', 'perp', 'tan', 'near', 'grid'];

export const SNAP_LABELS: Record<SnapKind, string> = {
    int: 'Пересечение',
    end: 'Конечная точка',
    mid: 'Середина',
    center: 'Центр',
    quad: 'Квадрант',
    node: 'Точка',
    ins: 'Вставка',
    perp: 'Нормаль',
    tan: 'Касательная',
    near: 'На объекте',
    grid: 'Сетка',
};

export interface Vec {
    x: number;
    y: number;
}

export interface SnapHit extends Vec {
    kind: SnapKind | 'ortho' | 'polar' | 'free';
}

export interface SnapOptions {
    kinds: Set<SnapKind>;
    grid: number;
    ortho: boolean;
    polar: boolean;
}

export const DEFAULT_SNAP_OPTIONS = (): SnapOptions => ({
    kinds: new Set<SnapKind>(SNAP_ORDER.filter((k) => k !== 'grid')),
    grid: 10,
    ortho: false,
    polar: false,
});

/* ------------------------------------------------------------ примитивы */

interface Seg {
    ax: number;
    ay: number;
    bx: number;
    by: number;
    q: number;
}

/** Дуга: из угла a0 против часовой стрелки на sweep радиан (full — полная окружность). */
interface Arc {
    cx: number;
    cy: number;
    r: number;
    a0: number;
    sweep: number;
    full: boolean;
    q: number;
}

interface Pt {
    x: number;
    y: number;
    kind: SnapKind;
    q: number;
}

const TAU = Math.PI * 2;
const EPS = 1e-9;

/* ------------------------------------------------------- матрицы 2D (a b c d e f) */

type M = [number, number, number, number, number, number];
const ID: M = [1, 0, 0, 1, 0, 0];

/** m ∘ n: сначала применяется n, затем m. */
function mul(m: M, n: M): M {
    return [
        m[0] * n[0] + m[2] * n[1],
        m[1] * n[0] + m[3] * n[1],
        m[0] * n[2] + m[2] * n[3],
        m[1] * n[2] + m[3] * n[3],
        m[0] * n[4] + m[2] * n[5] + m[4],
        m[1] * n[4] + m[3] * n[5] + m[5],
    ];
}

function ap(m: M, x: number, y: number): Vec {
    return { x: m[0] * x + m[2] * y + m[4], y: m[1] * x + m[3] * y + m[5] };
}

const translate = (x: number, y: number): M => [1, 0, 0, 1, x, y];
const rotate = (a: number): M => [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a), 0, 0];
const scale = (sx: number, sy: number): M => [sx, 0, 0, sy, 0, 0];

/* -------------------------------------------------------- пространственная сетка */

class Grid<T extends { q: number }> {
    private cells = new Map<number, T[]>();
    private big: T[] = [];
    private readonly cs: number;
    private readonly ox: number;
    private readonly oy: number;

    constructor(cellSize: number, ox: number, oy: number) {
        this.cs = cellSize > 0 ? cellSize : 1;
        this.ox = ox;
        this.oy = oy;
    }

    private key(ix: number, iy: number): number {
        return (ix + 1e6) * 2e6 + (iy + 1e6);
    }

    add(item: T, x0: number, y0: number, x1: number, y1: number): void {
        const i0 = Math.floor((x0 - this.ox) / this.cs);
        const j0 = Math.floor((y0 - this.oy) / this.cs);
        const i1 = Math.floor((x1 - this.ox) / this.cs);
        const j1 = Math.floor((y1 - this.oy) / this.cs);
        if ((i1 - i0 + 1) * (j1 - j0 + 1) > 4096) {
            this.big.push(item);
            return;
        }
        for (let i = i0; i <= i1; i++) {
            for (let j = j0; j <= j1; j++) {
                const k = this.key(i, j);
                const list = this.cells.get(k);
                if (list) list.push(item);
                else this.cells.set(k, [item]);
            }
        }
    }

    query(x0: number, y0: number, x1: number, y1: number, stamp: number, out: T[]): void {
        const i0 = Math.floor((x0 - this.ox) / this.cs);
        const j0 = Math.floor((y0 - this.oy) / this.cs);
        const i1 = Math.floor((x1 - this.ox) / this.cs);
        const j1 = Math.floor((y1 - this.oy) / this.cs);
        const take = (list: T[]) => {
            for (const item of list) {
                if (item.q === stamp) continue;
                item.q = stamp;
                out.push(item);
            }
        };
        for (let i = i0; i <= i1; i++) {
            for (let j = j0; j <= j1; j++) {
                const list = this.cells.get(this.key(i, j));
                if (list) take(list);
            }
        }
        take(this.big);
    }
}

/* ------------------------------------------------------------- геометрия */

function normAngle(a: number): number {
    let r = a % TAU;
    if (r < 0) r += TAU;
    return r;
}

function inSweep(arc: Arc, angle: number): boolean {
    if (arc.full) return true;
    return normAngle(angle - arc.a0) <= arc.sweep + 1e-9;
}

function arcPoint(arc: Arc, angle: number): Vec {
    return { x: arc.cx + arc.r * Math.cos(angle), y: arc.cy + arc.r * Math.sin(angle) };
}

/** Дуга по bulge (DXF): от p до q, bulge > 0 — против часовой стрелки. */
function bulgeArc(p: Vec, q: Vec, bulge: number): { cx: number; cy: number; r: number; a0: number; sweep: number } | null {
    const reversed = bulge < 0;
    const s = reversed ? q : p;
    const e = reversed ? p : q;
    const b = Math.abs(bulge);
    const dx = e.x - s.x;
    const dy = e.y - s.y;
    const chord = Math.hypot(dx, dy);
    if (chord < EPS) return null;
    const theta = 4 * Math.atan(b); // включённый угол, (0, 2π)
    const r = chord / (2 * Math.sin(theta / 2));
    const h = r * Math.cos(theta / 2);
    const nx = -dy / chord;
    const ny = dx / chord;
    const mx = (s.x + e.x) / 2 + nx * h;
    const my = (s.y + e.y) / 2 + ny * h;
    const a0 = Math.atan2(s.y - my, s.x - mx);
    return { cx: mx, cy: my, r: Math.abs(r), a0, sweep: theta };
}

/** Пересечения двух примитивов (отрезок/дуга), только точки, попадающие на сами объекты. */
function intersectPrims(a: Seg | Arc, b: Seg | Arc): Vec[] {
    const isSeg = (v: Seg | Arc): v is Seg => (v as Seg).ax !== undefined;
    const out: Vec[] = [];
    if (isSeg(a) && isSeg(b)) {
        const d1x = a.bx - a.ax;
        const d1y = a.by - a.ay;
        const d2x = b.bx - b.ax;
        const d2y = b.by - b.ay;
        const den = d1x * d2y - d1y * d2x;
        if (Math.abs(den) < EPS) return out;
        const t = ((b.ax - a.ax) * d2y - (b.ay - a.ay) * d2x) / den;
        const u = ((b.ax - a.ax) * d1y - (b.ay - a.ay) * d1x) / den;
        if (t >= -1e-9 && t <= 1 + 1e-9 && u >= -1e-9 && u <= 1 + 1e-9) {
            out.push({ x: a.ax + t * d1x, y: a.ay + t * d1y });
        }
        return out;
    }
    if (isSeg(a) !== isSeg(b)) {
        const s = isSeg(a) ? a : (b as Seg);
        const c = (isSeg(a) ? b : a) as Arc;
        const dx = s.bx - s.ax;
        const dy = s.by - s.ay;
        const fx = s.ax - c.cx;
        const fy = s.ay - c.cy;
        const A = dx * dx + dy * dy;
        const B = 2 * (dx * fx + dy * fy);
        const C = fx * fx + fy * fy - c.r * c.r;
        const disc = B * B - 4 * A * C;
        if (A < EPS || disc < 0) return out;
        const sq = Math.sqrt(disc);
        for (const t of [(-B - sq) / (2 * A), (-B + sq) / (2 * A)]) {
            if (t < -1e-9 || t > 1 + 1e-9) continue;
            const p = { x: s.ax + t * dx, y: s.ay + t * dy };
            if (inSweep(c, Math.atan2(p.y - c.cy, p.x - c.cx))) out.push(p);
        }
        return out;
    }
    // дуга–дуга
    const c1 = a as Arc;
    const c2 = b as Arc;
    const dx = c2.cx - c1.cx;
    const dy = c2.cy - c1.cy;
    const d = Math.hypot(dx, dy);
    if (d < EPS || d > c1.r + c2.r || d < Math.abs(c1.r - c2.r)) return out;
    const aa = (c1.r * c1.r - c2.r * c2.r + d * d) / (2 * d);
    const h = Math.sqrt(Math.max(0, c1.r * c1.r - aa * aa));
    const bx = c1.cx + (aa * dx) / d;
    const by = c1.cy + (aa * dy) / d;
    for (const sgn of [1, -1]) {
        const p = { x: bx - sgn * h * (dy / d), y: by + sgn * h * (dx / d) };
        if (inSweep(c1, Math.atan2(p.y - c1.cy, p.x - c1.cx)) && inSweep(c2, Math.atan2(p.y - c2.cy, p.x - c2.cx))) {
            out.push(p);
        }
    }
    return out;
}

function nearestOnSeg(s: Seg, p: Vec): { x: number; y: number; t: number } {
    const dx = s.bx - s.ax;
    const dy = s.by - s.ay;
    const L = dx * dx + dy * dy;
    let t = L < EPS ? 0 : ((p.x - s.ax) * dx + (p.y - s.ay) * dy) / L;
    t = Math.max(0, Math.min(1, t));
    return { x: s.ax + t * dx, y: s.ay + t * dy, t };
}

/* ------------------------------------------------------------ индекс */

export interface SnapStats {
    segments: number;
    arcs: number;
    points: number;
}

export class SnapIndex {
    readonly stats: SnapStats;
    private segs: Grid<Seg>;
    private arcs: Grid<Arc>;
    private pts: Grid<Pt>;
    private stamp = 1;

    private constructor(segs: Seg[], arcs: Arc[], pts: Pt[]) {
        // границы и размер сетки
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        const grow = (x: number, y: number) => {
            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
        };
        for (const s of segs) {
            grow(s.ax, s.ay);
            grow(s.bx, s.by);
        }
        for (const a of arcs) {
            grow(a.cx - a.r, a.cy - a.r);
            grow(a.cx + a.r, a.cy + a.r);
        }
        for (const p of pts) grow(p.x, p.y);
        if (!Number.isFinite(minX)) {
            minX = 0;
            minY = 0;
            maxX = 1;
            maxY = 1;
        }
        const extent = Math.max(maxX - minX, maxY - minY, 1e-6);
        const cs = extent / 256;
        this.segs = new Grid<Seg>(cs, minX, minY);
        this.arcs = new Grid<Arc>(cs, minX, minY);
        this.pts = new Grid<Pt>(cs, minX, minY);
        for (const s of segs) this.segs.add(s, Math.min(s.ax, s.bx), Math.min(s.ay, s.by), Math.max(s.ax, s.bx), Math.max(s.ay, s.by));
        for (const a of arcs) {
            const box = arcBox(a);
            this.arcs.add(a, box[0], box[1], box[2], box[3]);
        }
        for (const p of pts) this.pts.add(p, p.x, p.y, p.x, p.y);
        this.stats = { segments: segs.length, arcs: arcs.length, points: pts.length };
    }

    /** Собирает индекс из разобранного DXF (результат DxfViewer.GetDxf()). */
    static build(dxf: any, layerVisible: (name: string) => boolean): SnapIndex {
        const segs: Seg[] = [];
        const arcs: Arc[] = [];
        const pts: Pt[] = [];
        const blocks: Record<string, any> = dxf?.blocks ?? {};
        const budget = { items: 0 };
        const LIMIT = 1_500_000;

        const addSeg = (m: M, ax: number, ay: number, bx: number, by: number) => {
            const p = ap(m, ax, ay);
            const q = ap(m, bx, by);
            segs.push({ ax: p.x, ay: p.y, bx: q.x, by: q.y, q: 0 });
            pts.push({ x: p.x, y: p.y, kind: 'end', q: 0 }, { x: q.x, y: q.y, kind: 'end', q: 0 });
            pts.push({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2, kind: 'mid', q: 0 });
            budget.items++;
        };

        const addArc = (m: M, cx: number, cy: number, r: number, a0: number, sweep: number, full: boolean) => {
            if (r <= 0) return;
            const c = ap(m, cx, cy);
            const sx = Math.hypot(m[0], m[1]);
            const sy = Math.hypot(m[2], m[3]);
            const similar = Math.abs(sx - sy) < 1e-9 * Math.max(sx, sy, 1) && Math.abs(m[0] * m[2] + m[1] * m[3]) < 1e-9 * Math.max(sx, sy, 1) ** 2;
            budget.items++;
            if (similar) {
                const det = m[0] * m[3] - m[1] * m[2];
                const theta = Math.atan2(m[1], m[0]);
                const start = det > 0 ? a0 + theta : theta - (a0 + sweep);
                const arc: Arc = { cx: c.x, cy: c.y, r: r * sx, a0: normAngle(start), sweep, full, q: 0 };
                arcs.push(arc);
                if (!full) {
                    pts.push({ ...arcPoint(arc, arc.a0), kind: 'end', q: 0 });
                    pts.push({ ...arcPoint(arc, arc.a0 + sweep), kind: 'end', q: 0 });
                    pts.push({ ...arcPoint(arc, arc.a0 + sweep / 2), kind: 'mid', q: 0 });
                }
                pts.push({ x: c.x, y: c.y, kind: 'center', q: 0 });
                for (let k = 0; k < 4; k++) {
                    const ang = k * (Math.PI / 2);
                    const rel = normAngle(ang - arc.a0);
                    if (full || rel <= sweep + 1e-9) {
                        pts.push({ ...arcPoint(arc, ang), kind: 'quad', q: 0 });
                    }
                }
                return;
            }
            // неравномерный масштаб / зеркало с искажением: аппроксимируем отрезками
            const n = Math.max(12, Math.ceil((Math.abs(sweep) / (Math.PI / 36)))); // ~5° на сегмент
            let prev: Vec | null = null;
            let first: Vec | null = null;
            for (let i = 0; i <= n; i++) {
                const t = a0 + (sweep * i) / n;
                const p = ap(m, cx + r * Math.cos(t), cy + r * Math.sin(t));
                if (prev) segs.push({ ax: prev.x, ay: prev.y, bx: p.x, by: p.y, q: 0 });
                if (!first) first = p;
                prev = p;
            }
            if (!full && first && prev) {
                pts.push({ x: first.x, y: first.y, kind: 'end', q: 0 }, { x: prev.x, y: prev.y, kind: 'end', q: 0 });
            }
        };

        const walk = (entities: any[], m: M, parentVisible: boolean, depth: number) => {
            if (!Array.isArray(entities)) return;
            for (const e of entities) {
                if (budget.items > LIMIT) return;
                const layer: string = e?.layer ?? '0';
                const visible = layer === '0' ? parentVisible : layerVisible(layer);
                if (!visible) continue;
                const v: any[] = Array.isArray(e?.vertices) ? e.vertices : [];
                switch (e?.type) {
                    case 'LINE':
                        if (v.length >= 2) addSeg(m, v[0].x, v[0].y, v[1].x, v[1].y);
                        break;
                    case 'LWPOLYLINE':
                    case 'POLYLINE': {
                        const closed = !!e.shape;
                        const n = v.length;
                        const count = closed ? n : n - 1;
                        for (let i = 0; i < count && n > 1; i++) {
                            const p = v[i];
                            const q = v[(i + 1) % n];
                            const b = Number(p.bulge ?? 0);
                            if (Math.abs(b) < 1e-12) {
                                addSeg(m, p.x, p.y, q.x, q.y);
                            } else {
                                const arc = bulgeArc(p, q, b);
                                if (arc) addArc(m, arc.cx, arc.cy, arc.r, arc.a0, arc.sweep, false);
                                else addSeg(m, p.x, p.y, q.x, q.y);
                            }
                        }
                        for (const p of v) {
                            const w = ap(m, p.x, p.y);
                            pts.push({ x: w.x, y: w.y, kind: 'node', q: 0 });
                        }
                        break;
                    }
                    case 'CIRCLE':
                        if (e.center) addArc(m, e.center.x, e.center.y, Number(e.radius), 0, TAU, true);
                        break;
                    case 'ARC':
                        if (e.center) {
                            let sweep = Number(e.endAngle) - Number(e.startAngle);
                            if (sweep <= 0) sweep += TAU;
                            addArc(m, e.center.x, e.center.y, Number(e.radius), Number(e.startAngle), sweep, false);
                        }
                        break;
                    case 'ELLIPSE': {
                        if (!e.center || !e.majorAxisEndPoint) break;
                        const mx = e.majorAxisEndPoint.x;
                        const my = e.majorAxisEndPoint.y;
                        const k = Number(e.axisRatio ?? 1);
                        const s0 = Number(e.startAngle ?? 0);
                        let s1 = Number(e.endAngle ?? TAU);
                        if (s1 <= s0) s1 += TAU;
                        const full = Math.abs(s1 - s0 - TAU) < 1e-6;
                        const n = 96;
                        let prev: Vec | null = null;
                        for (let i = 0; i <= n; i++) {
                            const t = s0 + ((s1 - s0) * i) / n;
                            const p = ap(m, e.center.x + mx * Math.cos(t) - my * k * Math.sin(t), e.center.y + my * Math.cos(t) + mx * k * Math.sin(t));
                            if (prev) segs.push({ ax: prev.x, ay: prev.y, bx: p.x, by: p.y, q: 0 });
                            prev = p;
                        }
                        const c = ap(m, e.center.x, e.center.y);
                        pts.push({ x: c.x, y: c.y, kind: 'center', q: 0 });
                        budget.items++;
                        if (!full) {
                            const a = ap(m, e.center.x + mx * Math.cos(s0) - my * k * Math.sin(s0), e.center.y + my * Math.cos(s0) + mx * k * Math.sin(s0));
                            const b = ap(m, e.center.x + mx * Math.cos(s1) - my * k * Math.sin(s1), e.center.y + my * Math.cos(s1) + mx * k * Math.sin(s1));
                            pts.push({ x: a.x, y: a.y, kind: 'end', q: 0 }, { x: b.x, y: b.y, kind: 'end', q: 0 });
                        }
                        break;
                    }
                    case 'SPLINE': {
                        const cp: any[] = (Array.isArray(e.fitPoints) && e.fitPoints.length > 1 ? e.fitPoints : e.controlPoints) ?? [];
                        for (let i = 0; i + 1 < cp.length; i++) addSeg(m, cp[i].x, cp[i].y, cp[i + 1].x, cp[i + 1].y);
                        break;
                    }
                    case 'SOLID':
                    case '3DFACE': {
                        if (v.length >= 3) {
                            const order = e.type === 'SOLID' && v.length >= 4 ? [0, 1, 3, 2] : v.map((_, i) => i);
                            for (let i = 0; i < order.length; i++) {
                                const a = v[order[i]];
                                const b = v[order[(i + 1) % order.length]];
                                if (a && b) addSeg(m, a.x, a.y, b.x, b.y);
                            }
                        }
                        break;
                    }
                    case 'POINT':
                        if (e.position) {
                            const p = ap(m, e.position.x, e.position.y);
                            pts.push({ x: p.x, y: p.y, kind: 'node', q: 0 });
                        }
                        break;
                    case 'TEXT':
                    case 'MTEXT': {
                        const pos = e.startPoint ?? e.position;
                        if (pos) {
                            const p = ap(m, pos.x, pos.y);
                            pts.push({ x: p.x, y: p.y, kind: 'ins', q: 0 });
                        }
                        break;
                    }
                    case 'INSERT': {
                        const def = blocks[e.name];
                        if (!def || depth > 12 || !e.position) break;
                        const sx = Number(e.xScale ?? 1);
                        const sy = Number(e.yScale ?? 1);
                        const rot = (Number(e.rotation ?? 0) * Math.PI) / 180;
                        const base = def.position ?? { x: 0, y: 0 };
                        // p' = pos + R·S·(p − base)
                        const local: M = mul(translate(e.position.x, e.position.y), mul(rotate(rot), mul(scale(sx, sy), translate(-base.x, -base.y))));
                        const inner = mul(m, local);
                        walk(def.entities, inner, visible, depth + 1);
                        break;
                    }
                    default:
                        break;
                }
            }
        };

        walk(dxf?.entities ?? [], ID, true, 0);
        return new SnapIndex(segs, arcs, pts);
    }

    /**
     * Лучшая привязка для точки p. tol — радиус захвата в единицах чертежа.
     * last — предыдущая точка линейки (нужна для нормали/касательной и ортогонального режима).
     */
    resolve(p: Vec, tol: number, last: Vec | null, opt: SnapOptions): SnapHit {
        const on = opt.kinds;
        const x0 = p.x - tol;
        const y0 = p.y - tol;
        const x1 = p.x + tol;
        const y1 = p.y + tol;

        const segs: Seg[] = [];
        const arcs: Arc[] = [];
        const pts: Pt[] = [];
        this.segs.query(x0, y0, x1, y1, ++this.stamp, segs);
        this.arcs.query(x0, y0, x1, y1, ++this.stamp, arcs);
        this.pts.query(x0, y0, x1, y1, ++this.stamp, pts);
        const dense = segs.length + arcs.length > 4000;

        // 1. пересечения (только при разумной плотности, иначе — слишком дорого)
        if (on.has('int') && !dense) {
            let best: Vec | null = null;
            let bestD = tol;
            const prims: (Seg | Arc)[] = [...segs.slice(0, 60), ...arcs.slice(0, 60)];
            for (let i = 0; i < prims.length; i++) {
                for (let j = i + 1; j < prims.length; j++) {
                    for (const hit of intersectPrims(prims[i], prims[j])) {
                        const d = Math.hypot(hit.x - p.x, hit.y - p.y);
                        if (d <= bestD) {
                            bestD = d;
                            best = hit;
                        }
                    }
                }
            }
            if (best) return { x: best.x, y: best.y, kind: 'int' };
        }

        // 2. точечные привязки по приоритету
        for (const kind of ['end', 'mid', 'center', 'quad', 'node', 'ins'] as SnapKind[]) {
            if (!on.has(kind)) continue;
            let best: Pt | null = null;
            let bestD = tol;
            for (const q of pts) {
                if (q.kind !== kind) continue;
                const d = Math.hypot(q.x - p.x, q.y - p.y);
                if (d <= bestD) {
                    bestD = d;
                    best = q;
                }
            }
            if (best) return { x: best.x, y: best.y, kind };
        }

        // 3. нормаль и касательная (от предыдущей точки)
        if (last) {
            if (on.has('perp')) {
                let best: Vec | null = null;
                let bestD = tol;
                for (const s of segs) {
                    const dx = s.bx - s.ax;
                    const dy = s.by - s.ay;
                    const L = dx * dx + dy * dy;
                    if (L < EPS) continue;
                    const t = ((last.x - s.ax) * dx + (last.y - s.ay) * dy) / L;
                    if (t < 0 || t > 1) continue;
                    const f = { x: s.ax + t * dx, y: s.ay + t * dy };
                    const d = Math.hypot(f.x - p.x, f.y - p.y);
                    if (d <= bestD) {
                        bestD = d;
                        best = f;
                    }
                }
                for (const a of arcs) {
                    const dl = Math.hypot(last.x - a.cx, last.y - a.cy);
                    if (dl < EPS) continue;
                    const ang = Math.atan2(last.y - a.cy, last.x - a.cx);
                    for (const t of [ang, ang + Math.PI]) {
                        if (!inSweep(a, t)) continue;
                        const f = arcPoint(a, t);
                        const d = Math.hypot(f.x - p.x, f.y - p.y);
                        if (d <= bestD) {
                            bestD = d;
                            best = f;
                        }
                    }
                }
                if (best) return { x: best.x, y: best.y, kind: 'perp' };
            }
            if (on.has('tan')) {
                let best: Vec | null = null;
                let bestD = tol;
                for (const a of arcs) {
                    const dl = Math.hypot(last.x - a.cx, last.y - a.cy);
                    if (dl <= a.r + EPS) continue;
                    const th0 = Math.atan2(last.y - a.cy, last.x - a.cx);
                    const alpha = Math.acos(Math.min(1, a.r / dl));
                    for (const t of [th0 + alpha, th0 - alpha]) {
                        if (!inSweep(a, t)) continue;
                        const f = arcPoint(a, t);
                        const d = Math.hypot(f.x - p.x, f.y - p.y);
                        if (d <= bestD) {
                            bestD = d;
                            best = f;
                        }
                    }
                }
                if (best) return { x: best.x, y: best.y, kind: 'tan' };
            }
        }

        // 4. ближайшая точка на объекте
        if (on.has('near')) {
            let best: Vec | null = null;
            let bestD = tol;
            for (const s of segs) {
                const f = nearestOnSeg(s, p);
                const d = Math.hypot(f.x - p.x, f.y - p.y);
                if (d <= bestD) {
                    bestD = d;
                    best = f;
                }
            }
            for (const a of arcs) {
                const ang = Math.atan2(p.y - a.cy, p.x - a.cx);
                if (!inSweep(a, ang)) continue;
                const f = arcPoint(a, ang);
                const d = Math.abs(Math.hypot(p.x - a.cx, p.y - a.cy) - a.r);
                if (d <= bestD) {
                    bestD = d;
                    best = f;
                }
            }
            if (best) return { x: best.x, y: best.y, kind: 'near' };
        }

        // 5. ортогональный / полярный режим — от предыдущей точки
        let q: Vec = { x: p.x, y: p.y };
        let kind: SnapHit['kind'] = 'free';
        if (last) {
            if (opt.polar) {
                const dx = p.x - last.x;
                const dy = p.y - last.y;
                const len = Math.hypot(dx, dy);
                if (len > EPS) {
                    const step = Math.PI / 4;
                    const a = Math.round(Math.atan2(dy, dx) / step) * step;
                    q = { x: last.x + Math.cos(a) * len, y: last.y + Math.sin(a) * len };
                    kind = 'polar';
                }
            } else if (opt.ortho) {
                if (Math.abs(p.x - last.x) > Math.abs(p.y - last.y)) q = { x: p.x, y: last.y };
                else q = { x: last.x, y: p.y };
                kind = 'ortho';
            }
        }

        // 6. сетка
        if (on.has('grid') && opt.grid > 0) {
            const g = opt.grid;
            q = { x: Math.round(q.x / g) * g, y: Math.round(q.y / g) * g };
            kind = 'grid';
        }
        return { x: q.x, y: q.y, kind };
    }
}

function arcBox(a: Arc): [number, number, number, number] {
    const xs: number[] = [];
    const ys: number[] = [];
    const add = (ang: number) => {
        xs.push(a.cx + a.r * Math.cos(ang));
        ys.push(a.cy + a.r * Math.sin(ang));
    };
    if (a.full) {
        return [a.cx - a.r, a.cy - a.r, a.cx + a.r, a.cy + a.r];
    }
    add(a.a0);
    add(a.a0 + a.sweep);
    for (let k = -4; k <= 4; k++) {
        const ang = k * (Math.PI / 2);
        if (normAngle(ang - a.a0) <= a.sweep) add(ang);
    }
    return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}
