/**
 * MicroStation DGN (V7 и V8) → ASCII DXF, чтобы файл открывался штатным просмотрщиком DXF.
 *
 * Чтение — пакет @rodeo.build/dgn (MIT/Apache-2.0): V7 разбирается на JavaScript, V8 — через cadkit-wasm.
 * Здесь только запись DXF: слои, цвета (ближайший индекс ACI), линии, дуги, эллипсы (как полилинии),
 * полилинии, сплайны (уже выборка из библиотеки), точки, тексты с выравниванием, единицы ($INSUNITS).
 *
 * Ограничения: штриховка (fill) выводится контурами без заливки; 3D-тела, растры, ссылки на внешние
 * файлы и ячейки-блоки пропускаются или разворачиваются библиотекой; поворот эллипса в DGN не читается
 * (осевой эллипс).
 */

interface Pt { x: number; y: number }

interface DgnEntity {
    type: string;
    layer?: string;
    shape: { kind: string; [key: string]: unknown };
    style?: { color?: number; index?: number };
}

export interface DgnToDxfResult {
    dxf: string;
    entities: number;
    written: Record<string, number>;
    skipped: Record<string, number>;
    layers: number;
    version: 'V7' | 'V8' | 'неизвестно';
    mmPerUnit: number | null;
    contoursOnly: number;
}

// ACI: 1 красный, 2 жёлтый, 3 зелёный, 4 голубой, 5 синий, 6 пурпурный, 7 белый/чёрный
const ACI_PALETTE: [number, number, number, number][] = [
    [1, 255, 0, 0],
    [2, 255, 255, 0],
    [3, 0, 255, 0],
    [4, 0, 255, 255],
    [5, 0, 0, 255],
    [6, 255, 0, 255],
];

/** RGB (0xRRGGBB) → ACI. Белый и чёрный дают 7 (на светлом фоне DXF-просмотрщика видны как есть). */
export function aciOfRgb(rgb: number | undefined): number {
    if (rgb === undefined || rgb === null) return 7;
    const r = (rgb >> 16) & 0xff;
    const g = (rgb >> 8) & 0xff;
    const b = rgb & 0xff;
    if (r === g && g === b) return 7;
    let best = 7;
    let bestDist = Infinity;
    for (const [aci, pr, pg, pb] of ACI_PALETTE) {
        const d = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
        if (d < bestDist) {
            bestDist = d;
            best = aci;
        }
    }
    // почти серые и тёмные цвета ближе к белому
    const grey = Math.abs(r - g) < 40 && Math.abs(g - b) < 40 && Math.abs(r - b) < 40;
    return grey ? 7 : best;
}

function fmt(v: number): string {
    if (!Number.isFinite(v)) return '0';
    return String(Math.round(v * 1e6) / 1e6);
}

/** mmPerUnit → код $INSUNITS (как в INSUNITS из formats.ts). */
function insunitsOf(mmPerUnit: number | null): number {
    if (!mmPerUnit) return 0;
    const table: [number, number][] = [
        [25.4, 1],
        [304.8, 2],
        [1, 4],
        [10, 5],
        [1000, 6],
        [100, 14],
    ];
    for (const [mm, code] of table) if (Math.abs(mm - mmPerUnit) < 1e-6) return code;
    return 0;
}

export async function dgnToDxf(bytes: Uint8Array, name: string): Promise<DgnToDxfResult> {
    const { dgn } = await import('@rodeo.build/dgn');
    const read = dgn.read;
    if (!read) throw new Error('В пакете DGN нет функции чтения');
    const drawing = (await read(bytes, { name })) as unknown as {
        entities: DgnEntity[];
        mmPerUnit?: number;
        skipped?: Record<string, number>;
    };
    const mmPerUnit = typeof drawing.mmPerUnit === 'number' ? drawing.mmPerUnit : null;
    const version: DgnToDxfResult['version'] = bytes[0] === 0xd0 && bytes[1] === 0xcf ? 'V8' : 'V7';

    const body: string[] = [];
    const layers = new Set<string>(['0']);
    const written: Record<string, number> = {};
    const skipped: Record<string, number> = { ...(drawing.skipped ?? {}) };
    let contoursOnly = 0;

    const layerOf = (e: DgnEntity): string => {
        const layer = (e.layer ?? '0').replace(/[<>/\\":;?*|=`]/g, '_') || '0';
        layers.add(layer);
        return layer;
    };
    const head = (type: string, layer: string, aci: number) => {
        body.push('0', type, '8', layer, '62', String(aci));
    };
    const count = (key: string) => (written[key] = (written[key] ?? 0) + 1);
    const polyline = (layer: string, aci: number, points: Pt[], closed: boolean) => {
        if (points.length < 2) return false;
        head('LWPOLYLINE', layer, aci);
        body.push('90', String(points.length), '70', closed ? '1' : '0');
        for (const p of points) body.push('10', fmt(p.x), '20', fmt(p.y));
        return true;
    };
    /** Эллипс-дуга: выборка в полилинию (DXF R2000 с осевым эллипсом здесь не строим). */
    const ellipsePoints = (cx: number, cy: number, rx: number, ry: number, startDeg: number, sweepDeg: number): Pt[] => {
        const steps = Math.max(8, Math.min(256, Math.ceil(Math.abs(sweepDeg) / 3)));
        const out: Pt[] = [];
        for (let i = 0; i <= steps; i++) {
            const a = ((startDeg + (sweepDeg * i) / steps) * Math.PI) / 180;
            out.push({ x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a) });
        }
        return out;
    };

    for (const e of drawing.entities) {
        const layer = layerOf(e);
        const aci = aciOfRgb(e.style?.color ?? undefined);
        const s = e.shape as Record<string, any>;
        let ok = false;

        switch (s.kind) {
            case 'line':
                head('LINE', layer, aci);
                body.push('10', fmt(s.a.x), '20', fmt(s.a.y), '11', fmt(s.b.x), '21', fmt(s.b.y));
                ok = true;
                break;
            case 'polyline':
                ok = polyline(layer, aci, s.points as Pt[], !!s.closed);
                break;
            case 'arc': {
                const rx = Number(s.radius);
                const ry = Number(s.radiusY ?? s.radius);
                const sweep = Number(s.sweepAngle ?? 360);
                const start = Number(s.startAngle ?? 0);
                const c = s.center as Pt;
                if (Math.abs(rx - ry) < 1e-9 * Math.max(1, rx)) {
                    if (Math.abs(Math.abs(sweep) - 360) < 1e-9) {
                        head('CIRCLE', layer, aci);
                        body.push('10', fmt(c.x), '20', fmt(c.y), '40', fmt(rx));
                    } else {
                        // DXF-дуга идёт против часовой стрелки от start до end
                        const a0 = sweep >= 0 ? start : start + sweep;
                        const a1 = sweep >= 0 ? start + sweep : start;
                        head('ARC', layer, aci);
                        body.push('10', fmt(c.x), '20', fmt(c.y), '40', fmt(rx), '50', fmt(((a0 % 360) + 360) % 360), '51', fmt(((a1 % 360) + 360) % 360));
                    }
                    ok = true;
                } else {
                    ok = polyline(layer, aci, ellipsePoints(c.x, c.y, rx, ry, start, sweep), Math.abs(Math.abs(sweep) - 360) < 1e-9);
                }
                break;
            }
            case 'point':
                head('POINT', layer, aci);
                body.push('10', fmt(s.at.x), '20', fmt(s.at.y));
                ok = true;
                break;
            case 'text': {
                head('TEXT', layer, aci);
                const h = Number(s.hAlign ?? 0);
                const v = Number(s.vAlign ?? 0);
                body.push('10', fmt(s.at.x), '20', fmt(s.at.y), '40', fmt(Number(s.height ?? 1)));
                body.push('1', String(s.text ?? '').replace(/[\r\n]+/g, ' '));
                if (s.rotation) body.push('50', fmt(Number(s.rotation)));
                if (s.widthFactor && Number(s.widthFactor) !== 1) body.push('41', fmt(Number(s.widthFactor)));
                if (h || v) {
                    // при выравнивании DXF берёт точку выравнивания из группы 11
                    body.push('72', String(h), '11', fmt(s.at.x), '21', fmt(s.at.y), '73', String(v));
                }
                ok = true;
                break;
            }
            case 'fill': {
                // штриховка: каждый контур выводится замкнутой полилинией (без заливки)
                const rings = (s.rings as Pt[][]) ?? [];
                for (const ring of rings) if (polyline(layer, aci, ring, true)) contoursOnly++;
                ok = rings.length > 0;
                break;
            }
            default:
                ok = false;
        }

        if (ok) count(e.type);
        else skipped[`${e.type}:${s.kind}`] = (skipped[`${e.type}:${s.kind}`] ?? 0) + 1;
    }

    const out: string[] = [];
    const put = (code: string | number, value: string | number) => out.push(String(code), String(value));
    put(0, 'SECTION');
    put(2, 'HEADER');
    put(9, '$ACADVER');
    // R2013: текст в UTF-8, кириллица в надписях сохраняется
    put(1, 'AC1027');
    put(9, '$INSUNITS');
    put(70, insunitsOf(mmPerUnit));
    put(0, 'ENDSEC');
    put(0, 'SECTION');
    put(2, 'TABLES');
    put(0, 'TABLE');
    put(2, 'LAYER');
    put(70, layers.size);
    for (const layer of layers) {
        put(0, 'LAYER');
        put(2, layer);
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
    for (let i = 0; i < body.length; i += 2) put(body[i], body[i + 1] ?? '');
    put(0, 'ENDSEC');
    put(0, 'EOF');

    const total = Object.values(written).reduce((a, b) => a + b, 0);
    return {
        dxf: out.join('\n') + '\n',
        entities: total,
        written,
        skipped,
        layers: layers.size,
        version,
        mmPerUnit,
        contoursOnly,
    };
}
