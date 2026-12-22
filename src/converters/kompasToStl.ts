/**
 * Геометрия КОМПАС-3D (набор треугольных частей) → бинарный STL в мм.
 * Открываем STL штатным просмотрщиком, поэтому 3D-вид и линейка работают как обычно.
 */
export interface MeshPart {
    positions: ArrayLike<number>;
    indices: ArrayLike<number>;
}

export function partsToStl(parts: MeshPart[]): ArrayBuffer {
    let triangles = 0;
    for (const p of parts) triangles += Math.floor(p.indices.length / 3);
    const buffer = new ArrayBuffer(84 + triangles * 50);
    const view = new DataView(buffer);
    view.setUint32(80, triangles, true);
    let offset = 84;
    for (const p of parts) {
        const pos = p.positions;
        const idx = p.indices;
        for (let t = 0; t + 2 < idx.length; t += 3) {
            const ia = idx[t] * 3;
            const ib = idx[t + 1] * 3;
            const ic = idx[t + 2] * 3;
            const ax = pos[ia], ay = pos[ia + 1], az = pos[ia + 2];
            const bx = pos[ib], by = pos[ib + 1], bz = pos[ib + 2];
            const cx = pos[ic], cy = pos[ic + 1], cz = pos[ic + 2];
            const ux = bx - ax, uy = by - ay, uz = bz - az;
            const vx = cx - ax, vy = cy - ay, vz = cz - az;
            let nx = uy * vz - uz * vy;
            let ny = uz * vx - ux * vz;
            let nz = ux * vy - uy * vx;
            const len = Math.hypot(nx, ny, nz) || 1;
            nx /= len; ny /= len; nz /= len;
            view.setFloat32(offset, nx, true);
            view.setFloat32(offset + 4, ny, true);
            view.setFloat32(offset + 8, nz, true);
            view.setFloat32(offset + 12, ax, true);
            view.setFloat32(offset + 16, ay, true);
            view.setFloat32(offset + 20, az, true);
            view.setFloat32(offset + 24, bx, true);
            view.setFloat32(offset + 28, by, true);
            view.setFloat32(offset + 32, bz, true);
            view.setFloat32(offset + 36, cx, true);
            view.setFloat32(offset + 40, cy, true);
            view.setFloat32(offset + 44, cz, true);
            view.setUint16(offset + 48, 0, true);
            offset += 50;
        }
    }
    return buffer;
}
