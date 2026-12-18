/**
 * AutoCAD DXB (Drawing Interchange Binary) → DXF.
 *
 * Формат описан в документации AutoCAD R12 (DXF Reference): заголовок
 * «AutoCAD DXB 1.0», далее записи «код типа + данные» в порядке байтов Intel.
 * Поддерживаются: линия (1) с продолжением (130), точка (2), окружность (3),
 * дуга (8), трасса/солид (9, 11) с расширением (131), полилиния (19/20/17),
 * 3D-грань (22), масштаб (128), слой (129), bulge (133). Прочие записи
 * (блоки, ширины и т.п.) пропускаются с сохранением порядка чтения.
 */
import { DxfWriter } from './dxfWriter';

const HEADER = 'AutoCAD DXB 1.0';

export interface DxbResult {
    dxf: string;
    entities: number;
    layers: number;
}

export function dxbToDxf(buffer: ArrayBuffer): DxbResult {
    const bytes = new Uint8Array(buffer);
    const view = new DataView(buffer);
    const head = new TextDecoder('latin1').decode(bytes.subarray(0, HEADER.length));
    if (head !== HEADER) throw new Error('Это не файл DXB (нет заголовка «AutoCAD DXB 1.0»)');

    const out = new DxfWriter();
    let pos = 19; // заголовок 19 байт
    let scale = 1;
    let layer = '0';
    let entities = 0;
    let lastLine: { layer: string; x: number; y: number; points: { x: number; y: number; bulge?: number }[] } | null = null;
    let lastPoly: { layer: string; points: { x: number; y: number; bulge?: number }[]; closed: boolean } | null = null;
    let lastTrace: { layer: string; points: { x: number; y: number }[] } | null = null;
    let pendingPolyline = false;
    let polyPoints: { x: number; y: number }[] = [];
    let polyClosed = false;

    const need = (n: number) => {
        if (pos + n > bytes.length) throw new Error('Файл DXB обрывается посреди записи');
    };
    const i16 = (): number => {
        need(2);
        const v = view.getInt16(pos, true);
        pos += 2;
        return v;
    };
    const i32 = (): number => {
        need(4);
        const v = view.getInt32(pos, true);
        pos += 4;
        return v;
    };
    const f64 = (): number => {
        need(8);
        const v = view.getFloat64(pos, true);
        pos += 8;
        return v;
    };
    const X = (v: number) => v * scale;
    const flushLine = () => {
        if (lastLine) {
            out.polyline(lastLine.layer, lastLine.points);
            lastLine = null;
        }
    };
    const flushPolyline = () => {
        if (lastPoly) {
            out.polyline(lastPoly.layer, lastPoly.points, lastPoly.closed);
            lastPoly = null;
        }
    };
    const flushTrace = () => {
        if (lastTrace) {
            out.quad(lastTrace.layer, lastTrace.points);
            lastTrace = null;
        }
    };

    while (pos < bytes.length) {
        const type = bytes[pos++];
        if (type === 0) break; // терминатор
        // сбрасываем «накопители» при смене типа записи (кроме расширений, которые продолжают предыдущую)
        if (![130, 131, 133, 20, 17].includes(type)) {
            flushTrace();
        }
        switch (type) {
            case 1: {
                flushLine();
                flushPolyline();
                const x1 = X(i16());
                const y1 = X(i16());
                const x2 = X(i16());
                const y2 = X(i16());
                lastLine = { layer, x: x2, y: y2, points: [{ x: x1, y: y1 }, { x: x2, y: y2 }] };
                entities++;
                break;
            }
            case 130: {
                // продолжение линии: от конца предыдущей линии до новой точки
                const x = X(i16());
                const y = X(i16());
                if (lastLine) {
                    lastLine.points.push({ x, y });
                    lastLine.x = x;
                    lastLine.y = y;
                } else {
                    flushPolyline();
                    lastLine = { layer, x, y, points: [{ x, y }] };
                }
                break;
            }
            case 133: {
                // bulge (u-: 32-битное число с масштабом 2^16 или число с плавающей точкой)
                const bulge = i32() / 65536;
                // bulge относится к только что нарисованному сегменту: от предпоследней точки к последней
                if (lastLine && lastLine.points.length >= 2) {
                    lastLine.points[lastLine.points.length - 2].bulge = bulge;
                }
                break;
            }
            case 2: {
                flushLine();
                flushPolyline();
                out.point(layer, X(i16()), X(i16()));
                entities++;
                break;
            }
            case 3: {
                flushLine();
                flushPolyline();
                const cx = X(i16());
                const cy = X(i16());
                const r = X(i16());
                out.circle(layer, cx, cy, r);
                entities++;
                break;
            }
            case 8: {
                flushLine();
                flushPolyline();
                const cx = X(i16());
                const cy = X(i16());
                const r = X(i16());
                // углы: 32-битные целые в миллионных долях градуса
                const a0 = i32() / 1e6;
                const a1 = i32() / 1e6;
                out.arc(layer, cx, cy, r, a0, a1);
                entities++;
                break;
            }
            case 9:
            case 11: {
                flushLine();
                flushPolyline();
                const pts: { x: number; y: number }[] = [];
                for (let k = 0; k < 4; k++) pts.push({ x: X(i16()), y: X(i16()) });
                lastTrace = { layer, points: pts };
                entities++;
                break;
            }
            case 131: {
                // расширение трассы: третья и четвёртая вершины
                const x3 = X(i16());
                const y3 = X(i16());
                const x4 = X(i16());
                const y4 = X(i16());
                if (lastTrace) lastTrace.points = [lastTrace.points[0], lastTrace.points[1], { x: x3, y: y3 }, { x: x4, y: y4 }];
                break;
            }
            case 17: {
                // конец полилинии
                if (pendingPolyline) {
                    pendingPolyline = false;
                    if (polyPoints.length) {
                        out.polyline(layer, polyPoints, polyClosed);
                        entities++;
                    }
                    polyPoints = [];
                }
                break;
            }
            case 19: {
                flushLine();
                flushPolyline();
                polyClosed = i16() !== 0;
                pendingPolyline = true;
                polyPoints = [];
                break;
            }
            case 20: {
                const x = X(i16());
                const y = X(i16());
                polyPoints.push({ x, y });
                break;
            }
            case 22: {
                flushLine();
                flushPolyline();
                const p: { x: number; y: number }[] = [];
                for (let k = 0; k < 4; k++) {
                    p.push({ x: X(i16()), y: X(i16()) });
                    i16(); // z
                }
                out.quad(layer, p, true);
                entities++;
                break;
            }
            case 128: {
                scale = f64();
                break;
            }
            case 129: {
                // имя слоя — строка с завершающим NUL
                let end = pos;
                while (end < bytes.length && bytes[end] !== 0) end++;
                const name = new TextDecoder('latin1').decode(bytes.subarray(pos, end)).trim();
                pos = end + 1;
                layer = name || '0';
                break;
            }
            case 132: {
                // базовая точка блока — не влияет на вид чертежа
                i16();
                i16();
                break;
            }
            case 134: {
                // ширина начала и конца — не используется
                i16();
                i16();
                break;
            }
            default:
                throw new Error(`Неизвестная запись DXB (код ${type}) на байте ${pos - 1}`);
        }
    }
    flushLine();
    flushPolyline();
    flushTrace();
    if (pendingPolyline && polyPoints.length) out.polyline(layer, polyPoints, polyClosed);

    const dxf = out.toString();
    return { dxf, entities, layers: (dxf.match(/^LAYER$/gm) ?? []).length };
}
