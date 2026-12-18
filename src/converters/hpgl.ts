/**
 * HPGL / HPGL/2 / PLT → DXF.
 *
 * Плоттерный язык описывает штрихи пера: PU (перо поднято), PD (опущено),
 * PA/PR (абсолютные/относительные координаты), CI/AA/AR (окружности и дуги),
 * LB (текст), SP (выбор пера → слой). Конвертер разбирает эти команды и
 * пишет DXF с полилиниями по слоям «PEN n». Координаты плоттера переводятся
 * в миллиметры (1 шаг плоттера = 0,025 мм, как в HP-GL по умолчанию).
 *
 * Не поддерживаются: растровые и закраски (FT/RF/PE-кодирование), часть команд
 * HPGL/2 (прозрачность, ColorPlane). Масштаб SC учитывается только для
 * пользовательских единиц в мм (как в большинстве плоттерных файлов).
 */

const STEP_MM = 0.025; // HP-GL: 40 шагов на миллиметр
const ARC_SEGMENTS_PER_TURN = 96;

interface Polyline {
    layer: string;
    points: { x: number; y: number }[];
}

interface TextItem {
    layer: string;
    x: number;
    y: number;
    height: number;
    text: string;
}

export interface HpglResult {
    dxf: string;
    polylines: number;
    texts: number;
    pens: number[];
}

function tokenize(raw: string): { op: string; args: string }[] {
    // убираем обёртки PJL/UIL и ESC-последовательности входа/выхода из HP-GL
    let text = raw.replace(/\x1B%-?\d*[A-Z]/g, '').replace(/\x1B\.[^\x1B;]*/g, '').replace(/\x1B[^\x1B]{0,8}/g, '');
    text = text.replace(/\r/g, '').replace(/\n/g, ';');
    const out: { op: string; args: string }[] = [];
    let i = 0;
    while (i < text.length) {
        const ch = text[i];
        if (/\s|;/.test(ch)) {
            i++;
            continue;
        }
        const op = text.slice(i, i + 2).toUpperCase();
        if (!/^[A-Z]{2}$/.test(op)) {
            i++;
            continue;
        }
        i += 2;
        if (op === 'LB') {
            // текст до символа ETX (\x03) или до конца строки
            const end = text.indexOf('\x03', i);
            const stop = end >= 0 ? end : text.length;
            out.push({ op, args: text.slice(i, stop) });
            i = end >= 0 ? end + 1 : stop;
            continue;
        }
        const semi = text.indexOf(';', i);
        const stop = semi >= 0 ? semi : text.length;
        // аргументы — до ближайшей следующей пары букв (если «;» пропущен)
        const rest = text.slice(i, stop);
        const nextOp = rest.search(/[A-Za-z]/);
        const args = nextOp >= 0 ? rest.slice(0, nextOp) : rest;
        out.push({ op, args });
        i += args.length;
    }
    return out;
}

function numbers(args: string): number[] {
    const m = args.match(/[+-]?(\d+\.?\d*|\.\d+)/g);
    return m ? m.map(Number) : [];
}

export function hpglToDxf(raw: string): HpglResult {
    const ops = tokenize(raw);
    const polylines: Polyline[] = [];
    const texts: TextItem[] = [];
    const pens = new Set<number>();

    let x = 0;
    let y = 0;
    let down = false;
    let relative = false;
    let pen = 1;
    let current: Polyline | null = null;
    let charHeight = 2.8; // мм, по умолчанию для LB
    const layerName = () => `PEN ${pen}`;

    const startRun = () => {
        current = { layer: layerName(), points: [{ x, y }] };
        polylines.push(current);
        pens.add(pen);
    };
    const endRun = () => {
        current = null;
    };
    const lineTo = (nx: number, ny: number) => {
        if (!down) {
            x = nx;
            y = ny;
            endRun();
            return;
        }
        if (!current) startRun();
        current!.points.push({ x: nx, y: ny });
        x = nx;
        y = ny;
    };
    const moveTo = (nx: number, ny: number) => {
        x = nx;
        y = ny;
        if (down) {
            if (!current) startRun();
            current!.points.push({ x, y });
        }
    };
    const pair = (n: number[], i: number): [number, number] => [
        relative ? x + n[i] : n[i],
        relative ? y + n[i + 1] : n[i + 1],
    ];

    for (const { op, args } of ops) {
        const n = numbers(args);
        switch (op) {
            case 'IN':
                x = 0;
                y = 0;
                down = false;
                relative = false;
                endRun();
                break;
            case 'PU':
                down = false;
                endRun();
                for (let i = 0; i + 1 < n.length; i += 2) {
                    const [nx, ny] = pair(n, i);
                    moveTo(nx, ny);
                }
                break;
            case 'PD':
                down = true;
                endRun();
                if (n.length >= 2) {
                    startRun();
                    for (let i = 0; i + 1 < n.length; i += 2) {
                        const [nx, ny] = pair(n, i);
                        lineTo(nx, ny);
                    }
                }
                break;
            case 'PA':
                relative = false;
                for (let i = 0; i + 1 < n.length; i += 2) {
                    const [nx, ny] = pair(n, i);
                    if (down) lineTo(nx, ny);
                    else moveTo(nx, ny);
                }
                break;
            case 'PR':
                relative = true;
                for (let i = 0; i + 1 < n.length; i += 2) {
                    const [nx, ny] = pair(n, i);
                    if (down) lineTo(nx, ny);
                    else moveTo(nx, ny);
                }
                break;
            case 'SP': {
                endRun();
                pen = n.length ? Math.max(0, Math.round(n[0])) : 0;
                pens.add(pen);
                break;
            }
            case 'CI': {
                // окружность с центром в текущей точке
                const r = Math.abs(n[0] ?? 0);
                if (!r) break;
                endRun();
                const pts: { x: number; y: number }[] = [];
                const segs = ARC_SEGMENTS_PER_TURN;
                for (let k = 0; k <= segs; k++) {
                    const a = (2 * Math.PI * k) / segs;
                    pts.push({ x: x + r * Math.cos(a), y: y + r * Math.sin(a) });
                }
                polylines.push({ layer: layerName(), points: pts });
                pens.add(pen);
                break;
            }
            case 'AA':
            case 'AR': {
                // дуга: AA — центр (cx, cy) абсолютный, AR — относительно текущей точки
                if (n.length < 3) break;
                const cx = op === 'AA' ? (relative ? x + n[0] : n[0]) : x + n[0];
                const cy = op === 'AA' ? (relative ? y + n[1] : n[1]) : y + n[1];
                const sweep = (n[2] * Math.PI) / 180;
                const r = Math.hypot(x - cx, y - cy);
                if (!r) break;
                const a0 = Math.atan2(y - cy, x - cx);
                const segs = Math.max(8, Math.ceil((Math.abs(sweep) / (2 * Math.PI)) * ARC_SEGMENTS_PER_TURN));
                const pts: { x: number; y: number }[] = [];
                for (let k = 0; k <= segs; k++) {
                    const a = a0 + (sweep * k) / segs;
                    pts.push({ x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) });
                }
                if (down) {
                    polylines.push({ layer: layerName(), points: pts });
                    pens.add(pen);
                }
                const last = pts[pts.length - 1];
                x = last.x;
                y = last.y;
                break;
            }
            case 'EA':
            case 'ER': {
                // прямоугольник: EA — по абсолютным углам, ER — относительно текущей точки
                if (n.length < 2) break;
                const x2 = op === 'EA' ? n[0] : x + n[0];
                const y2 = op === 'EA' ? n[1] : y + n[1];
                polylines.push({
                    layer: layerName(),
                    points: [
                        { x, y },
                        { x: x2, y },
                        { x: x2, y: y2 },
                        { x, y: y2 },
                        { x, y },
                    ],
                });
                pens.add(pen);
                break;
            }
            case 'SI': {
                // SI w,h — размер символа в сантиметрах (абсолютный)
                if (n.length >= 2 && n[1] > 0) charHeight = n[1] * 10;
                break;
            }
            case 'LB': {
                const text = args.replace(/[\x00-\x08\x0A-\x1F]/g, '').trim();
                if (text) {
                    texts.push({ layer: layerName(), x, y, height: charHeight, text });
                    pens.add(pen);
                }
                break;
            }
            default:
                break;
        }
    }

    const dxf = buildDxf(polylines, texts);
    return { dxf, polylines: polylines.length, texts: texts.length, pens: [...pens].sort((a, b) => a - b) };
}

function fmt(v: number): string {
    return (Math.round(v * 1e6) / 1e6).toString();
}

function buildDxf(polylines: Polyline[], texts: TextItem[]): string {
    const out: string[] = [];
    const push = (code: number | string, value: string | number) => out.push(String(code), String(value));
    const layers = new Set<string>(['0']);
    polylines.forEach((p) => layers.add(p.layer));
    texts.forEach((t) => layers.add(t.layer));

    // HEADER
    push(0, 'SECTION');
    push(2, 'HEADER');
    push(9, '$ACADVER');
    push(1, 'AC1015');
    push(9, '$INSUNITS');
    push(70, 4); // миллиметры
    push(9, '$MEASUREMENT');
    push(70, 1);
    push(0, 'ENDSEC');
    // TABLES (слои)
    push(0, 'SECTION');
    push(2, 'TABLES');
    push(0, 'TABLE');
    push(2, 'LAYER');
    push(70, layers.size);
    for (const name of layers) {
        push(0, 'LAYER');
        push(2, name);
        push(70, 0);
        push(62, 7);
        push(6, 'CONTINUOUS');
    }
    push(0, 'ENDTAB');
    push(0, 'ENDSEC');
    // BLOCKS
    push(0, 'SECTION');
    push(2, 'BLOCKS');
    push(0, 'ENDSEC');
    // ENTITIES
    push(0, 'SECTION');
    push(2, 'ENTITIES');
    for (const p of polylines) {
        if (p.points.length < 2) continue;
        push(0, 'LWPOLYLINE');
        push(8, p.layer);
        push(90, p.points.length);
        push(70, 0);
        for (const v of p.points) {
            push(10, fmt(v.x * STEP_MM));
            push(20, fmt(v.y * STEP_MM));
        }
    }
    for (const t of texts) {
        push(0, 'TEXT');
        push(8, t.layer);
        push(10, fmt(t.x * STEP_MM));
        push(20, fmt(t.y * STEP_MM));
        push(40, fmt(t.height));
        push(1, t.text);
    }
    push(0, 'ENDSEC');
    push(0, 'EOF');
    return out.join('\n') + '\n';
}
