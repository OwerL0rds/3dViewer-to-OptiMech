/**
 * Чертёж Inventor (.idw) → DXF с ортогональными видами связанной детали.
 *
 * Сам лист .idw закрытый, геометрию с листа мы не читаем. Вместо этого берём
 * деталь (.ipt), на которую ссылается чертёж, переводим её в STEP, триангулируем
 * через OpenCascade и строим три вида: спереди, сверху, слева (ГОСТ, первый угол).
 * Невидимые линии убираются через z-буфер. Результат — обычный DXF в мм,
 * поэтому он открывается штатным просмотрщиком DXF с линейкой и привязками.
 */
import { DxfWriter } from './dxfWriter';

export interface MeshLike {
    attributes: { position: { array: ArrayLike<number> } };
    index?: { array?: ArrayLike<number> };
}

export interface ProjectionResult {
    dxf: string;
    edges: number;
    width: number;
    height: number;
    depth: number;
}

type V3 = [number, number, number];
type View = 'front' | 'top' | 'left';

const FEATURE_ANGLE_COS = Math.cos((20 * Math.PI) / 180);
const GRID = 480;
const GAP = 25; // мм между видами

/** Ссылка на деталь внутри чертежа: «Защитка 1.ipt» (имена в UTF-16 OLE-потоков). */
export function referencedParts(buffer: ArrayBuffer): string[] {
    const text = new TextDecoder('utf-16le').decode(buffer);
    const found = new Set<string>();
    // только буквы, цифры и обычные знаки имени: мусорные байты (U+FFFD) в имя не попадают
    const re = /[\p{L}\p{N} _\-().]{1,120}\.ipt/giu;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text))) found.add(m[0].trim());
    return [...found];
}

function projectPoint(view: View, p: V3): [number, number, number] {
    // возвращает [u, v, depth]; depth больше — ближе к наблюдателю
    const [x, y, z] = p;
    if (view === 'front') return [x, z, -y];
    if (view === 'top') return [x, y, z];
    return [y, z, -x]; // вид слева
}

function collectTriangles(meshes: MeshLike[]): { pos: Float64Array; tris: Uint32Array } {
    let vertexTotal = 0;
    let triTotal = 0;
    for (const m of meshes) {
        vertexTotal += m.attributes.position.array.length / 3;
        triTotal += m.index?.array?.length ? m.index.array.length / 3 : m.attributes.position.array.length / 9;
    }
    const pos = new Float64Array(vertexTotal * 3);
    const tris = new Uint32Array(triTotal * 3);
    let vOff = 0;
    let tOff = 0;
    for (const m of meshes) {
        const src = m.attributes.position.array;
        const vCount = src.length / 3;
        for (let i = 0; i < src.length; i++) pos[vOff * 3 + i] = src[i];
        if (m.index?.array?.length) {
            for (let i = 0; i < m.index.array.length; i++) tris[tOff + i] = m.index.array[i] + vOff;
            tOff += m.index.array.length;
        } else {
            for (let i = 0; i < vCount; i++) tris[tOff + i] = i + vOff;
            tOff += vCount;
        }
        vOff += vCount;
    }
    return { pos, tris: tris.subarray(0, tOff) };
}

function vertex(pos: Float64Array, i: number): V3 {
    return [pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]];
}

function faceNormal(a: V3, b: V3, c: V3): V3 {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    const n: V3 = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const len = Math.hypot(n[0], n[1], n[2]) || 1;
    return [n[0] / len, n[1] / len, n[2] / len];
}

interface Edge {
    a: V3;
    b: V3;
    normals: V3[];
}

/** Рёбра, видимые как граница или перегиб (угол между гранями > 20°). */
function featureEdges(pos: Float64Array, tris: Uint32Array): Edge[] {
    const map = new Map<string, Edge>();
    const q = (v: V3) => v.map((c) => Math.round(c * 1000)).join(',');
    for (let t = 0; t < tris.length; t += 3) {
        const ia = tris[t];
        const ib = tris[t + 1];
        const ic = tris[t + 2];
        const a = vertex(pos, ia);
        const b = vertex(pos, ib);
        const c = vertex(pos, ic);
        const n = faceNormal(a, b, c);
        if (!Number.isFinite(n[0])) continue;
        for (const [p, r] of [[a, b], [b, c], [c, a]] as [V3, V3][]) {
            const kp = q(p);
            const kr = q(r);
            if (kp === kr) continue;
            const key = kp < kr ? `${kp}|${kr}` : `${kr}|${kp}`;
            const e = map.get(key);
            if (e) e.normals.push(n);
            else map.set(key, { a: p, b: r, normals: [n] });
        }
    }
    const out: Edge[] = [];
    for (const e of map.values()) {
        if (e.normals.length === 1) {
            out.push(e);
            continue;
        }
        const n0 = e.normals[0];
        const n1 = e.normals[1];
        const dot = n0[0] * n1[0] + n0[1] * n1[1] + n0[2] * n1[2];
        if (e.normals.length > 2 || dot < FEATURE_ANGLE_COS) out.push(e);
    }
    return out;
}

/** Z-буфер вида: для каждой ячейки хранится самая близкая к наблюдателю глубина. */
class DepthMap {
    readonly cells: Float32Array;
    constructor(
        private minU: number,
        private minV: number,
        private scale: number,
        readonly w: number,
        readonly h: number,
    ) {
        this.cells = new Float32Array(w * h).fill(-Infinity);
    }

    cellOf(u: number, v: number): [number, number] {
        return [Math.floor((u - this.minU) * this.scale), Math.floor((v - this.minV) * this.scale)];
    }

    rasterize(a: [number, number, number], b: [number, number, number], c: [number, number, number]): void {
        const [ax, ay] = this.toCell(a);
        const [bx, by] = this.toCell(b);
        const [cx, cy] = this.toCell(c);
        const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx)));
        const x1 = Math.min(this.w - 1, Math.ceil(Math.max(ax, bx, cx)));
        const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy)));
        const y1 = Math.min(this.h - 1, Math.ceil(Math.max(ay, by, cy)));
        const den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
        if (Math.abs(den) < 1e-12) return;
        for (let y = y0; y <= y1; y++) {
            for (let x = x0; x <= x1; x++) {
                const px = x + 0.5;
                const py = y + 0.5;
                const l1 = ((by - cy) * (px - cx) + (cx - bx) * (py - cy)) / den;
                const l2 = ((cy - ay) * (px - cx) + (ax - cx) * (py - cy)) / den;
                const l3 = 1 - l1 - l2;
                if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
                const d = l1 * a[2] + l2 * b[2] + l3 * c[2];
                const i = y * this.w + x;
                if (d > this.cells[i]) this.cells[i] = d;
            }
        }
    }

    private toCell(p: [number, number, number]): [number, number] {
        return [(p[0] - this.minU) * this.scale, (p[1] - this.minV) * this.scale];
    }

    /** Видна ли точка (u, v, depth): ближайшая поверхность в ячейке не закрывает её. */
    visible(u: number, v: number, depth: number, tol: number): boolean {
        const [x, y] = this.cellOf(u, v);
        if (x < 0 || y < 0 || x >= this.w || y >= this.h) return true;
        return this.cells[y * this.w + x] <= depth + tol;
    }
}

function layoutOffsets(
    bbox: { min: V3; max: V3 },
): Record<View, { ox: number; oy: number }> {
    // первый угол (ГОСТ): вид сверху — под видом спереди, вид слева — справа от него
    const frontW = bbox.max[0] - bbox.min[0];
    const frontH = bbox.max[2] - bbox.min[2];
    const topH = bbox.max[1] - bbox.min[1];
    const front = { ox: 0, oy: 0 };
    const top = { ox: 0, oy: -(frontH / 2 + GAP + topH / 2) };
    const left = { ox: frontW / 2 + GAP + (bbox.max[1] - bbox.min[1]) / 2, oy: 0 };
    return { front, top, left };
}

export function projectIdwFromMeshes(meshes: MeshLike[], title: string): ProjectionResult {
    const { pos, tris } = collectTriangles(meshes);
    if (!tris.length) throw new Error('В детали нет треугольников для проекции');

    const min: V3 = [Infinity, Infinity, Infinity];
    const max: V3 = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < pos.length; i += 3) {
        for (let k = 0; k < 3; k++) {
            if (pos[i + k] < min[k]) min[k] = pos[i + k];
            if (pos[i + k] > max[k]) max[k] = pos[i + k];
        }
    }
    const size = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) || 1;
    const tol = size * 0.004;
    const edges = featureEdges(pos, tris);
    const bboxCenter = [0, 1, 2].map((k) => (min[k] + max[k]) / 2) as V3;
    const centered = { min: [min[0] - bboxCenter[0], min[1] - bboxCenter[1], min[2] - bboxCenter[2]] as V3, max: [max[0] - bboxCenter[0], max[1] - bboxCenter[1], max[2] - bboxCenter[2]] as V3 };
    const offsets = layoutOffsets(centered);

    const dxf = new DxfWriter();
    const views: View[] = ['front', 'top', 'left'];
    const names: Record<View, string> = { front: 'Вид спереди', top: 'Вид сверху', left: 'Вид слева' };

    // центрируем габариты каждого вида и строим z-буфер
    for (const view of views) {
        const o = offsets[view];
        // проекция вершин со сдвигом в центр листа
        const project = (p: V3): [number, number, number] => {
            const c: V3 = [p[0] - bboxCenter[0], p[1] - bboxCenter[1], p[2] - bboxCenter[2]];
            const [u, v, d] = projectPoint(view, c);
            return [u + o.ox, v + o.oy, d];
        };
        let minU = Infinity;
        let minV = Infinity;
        let maxU = -Infinity;
        let maxV = -Infinity;
        for (let i = 0; i < pos.length; i += 3) {
            const [u, v] = project([pos[i], pos[i + 1], pos[i + 2]]);
            if (u < minU) minU = u;
            if (u > maxU) maxU = u;
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
        }
        const span = Math.max(maxU - minU, maxV - minV) || 1;
        const scale = GRID / span;
        const w = Math.ceil((maxU - minU) * scale) + 2;
        const h = Math.ceil((maxV - minV) * scale) + 2;
        const depthMap = new DepthMap(minU - 1 / scale, minV - 1 / scale, scale, w, h);
        for (let t = 0; t < tris.length; t += 3) {
            const a = project(vertex(pos, tris[t]));
            const b = project(vertex(pos, tris[t + 1]));
            const c = project(vertex(pos, tris[t + 2]));
            depthMap.rasterize(a, b, c);
        }

        // видимые части рёбер
        const steps = 8;
        for (const e of edges) {
            const pa = project(e.a);
            const pb = project(e.b);
            for (let s = 0; s < steps; s++) {
                const t0 = s / steps;
                const t1 = (s + 1) / steps;
                const tm = (t0 + t1) / 2;
                const mu = pa[0] + (pb[0] - pa[0]) * tm;
                const mv = pa[1] + (pb[1] - pa[1]) * tm;
                const md = pa[2] + (pb[2] - pa[2]) * tm;
                if (!depthMap.visible(mu, mv, md, tol)) continue;
                dxf.line('ВИДИМЫЕ', pa[0] + (pb[0] - pa[0]) * t0, pa[1] + (pb[1] - pa[1]) * t0, pa[0] + (pb[0] - pa[0]) * t1, pa[1] + (pb[1] - pa[1]) * t1);
            }
        }

        // подпись вида под контуром
        dxf.text('ТЕКСТ', minU, minV - size * 0.06, size * 0.035, names[view]);
    }

    // габаритные размеры в мм (текстом): общий чертёж и подпись
    const dimW = (max[0] - min[0]).toFixed(1);
    const dimH = (max[2] - min[2]).toFixed(1);
    const dimD = (max[1] - min[1]).toFixed(1);
    const bottom = offsets.top.oy - (max[1] - min[1]) / 2 - size * 0.15;
    dxf.text('ТЕКСТ', -size / 2, bottom, size * 0.035, `${title}: габариты ${dimW} × ${dimD} × ${dimH} мм`);
    dxf.text('ТЕКСТ', -size / 2, bottom - size * 0.06, size * 0.03, 'Автопроекция связанной детали (невидимые линии скрыты, масштаб 1:1, мм)');

    return {
        dxf: dxf.toString(),
        edges: edges.length,
        width: max[0] - min[0],
        height: max[2] - min[2],
        depth: max[1] - min[1],
    };
}
