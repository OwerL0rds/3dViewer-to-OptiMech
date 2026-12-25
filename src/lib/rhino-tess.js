/**
 * Триангуляция геометрии Rhino (3DM) без сохранённых мешей.
 * rhino3dm 9.x в браузере не создаёт меши из NURBS, поэтому каждая грань строится сама:
 * сетка по параметрам поверхности, точки внутри границ (trim-кривые в UV) оставляются.
 */

const MESH_RES = 48; // отсчётов по каждому направлению на грань

function interval(iv) {
    if (iv == null) return [0, 1];
    if (typeof iv.T0 === 'number') return [iv.T0, iv.T1];
    if (typeof iv.t0 === 'number') return [iv.t0, iv.t1];
    if (Array.isArray(iv)) return [iv[0], iv[1]];
    return [iv[0] ?? 0, iv[1] ?? 1];
}

/** Точка в полигоне по правилу чёт-нечёт; loops — массив массивов [u,v]. */
function insideLoops(u, v, loops) {
    let inside = false;
    for (const poly of loops) {
        for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
            const [xi, yi] = poly[i];
            const [xj, yj] = poly[j];
            if ((yi > v) !== (yj > v) && u < ((xj - xi) * (v - yi)) / (yj - yi) + xi) inside = !inside;
        }
    }
    return inside;
}

/** Сэмплирует 2D-кривую loop.to2dCurve() в UV-полилинию. */
function sampleLoop(curve, n) {
    const [t0, t1] = interval(curve.domain);
    const pts = [];
    for (let i = 0; i <= n; i++) {
        const t = t0 + ((t1 - t0) * i) / n;
        const p = curve.pointAt(t);
        pts.push([p.X, p.Y]);
    }
    return pts;
}

/**
 * Триангулирует одну грань Brep.
 * Возвращает { positions: number[], indices: number[] } в координатах Rhino.
 */
export function tessellateFace(rhino, face, res = MESH_RES) {
    const surf = face.underlyingSurface();
    const [u0, u1] = interval(surf.domain(0));
    const [v0, v1] = interval(surf.domain(1));

    // Границы в UV (внешний и внутренние контуры)
    const loops = [];
    for (let i = 0; i < face.loops.count; i++) {
        const loop = face.loops.get(i);
        const curve = loop.to2dCurve();
        if (!curve) continue;
        loops.push(sampleLoop(curve, Math.max(64, res * 2)));
    }
    if (!loops.length) {
        // Нет границ: берём весь прямоугольник домена
        loops.push([[u0, v0], [u1, v0], [u1, v1], [u0, v1]]);
    }

    const nu = res;
    const nv = res;
    const grid = new Array((nu + 1) * (nv + 1));
    const positions = [];
    for (let j = 0; j <= nv; j++) {
        for (let i = 0; i <= nu; i++) {
            const u = u0 + ((u1 - u0) * i) / nu;
            const v = v0 + ((v1 - v0) * j) / nv;
            const [ok, p] = surf.evaluate(u, v, 0);
            grid[j * (nu + 1) + i] = ok ? positions.length / 3 : -1;
            if (!ok) { positions.push(0, 0, 0); continue; }
            positions.push(p.X, p.Y, p.Z);
        }
    }

    const indices = [];
    const reversed = !!face.orientationIsReversed;
    for (let j = 0; j < nv; j++) {
        for (let i = 0; i < nu; i++) {
            const u = u0 + ((u1 - u0) * (i + 0.5)) / nu;
            const v = v0 + ((v1 - v0) * (j + 0.5)) / nv;
            if (!insideLoops(u, v, loops)) continue;
            const a = grid[j * (nu + 1) + i];
            const b = grid[j * (nu + 1) + i + 1];
            const c = grid[(j + 1) * (nu + 1) + i + 1];
            const d = grid[(j + 1) * (nu + 1) + i];
            if (a < 0 || b < 0 || c < 0 || d < 0) continue;
            if (reversed) indices.push(a, c, b, a, d, c);
            else indices.push(a, b, c, a, c, d);
        }
    }
    return { positions, indices };
}
