/**
 * Enhanced Metafile (EMF) → SVG. Векторы листа КОМПАС, экспортированные в EMF, содержат точную
 * геометрию: линии (MOVETO/LINETO) в мировых координатах (MODIFYWORLDTRANSFORM / SETWORLDTRANSFORM)
 * и текст (EXTTEXTOUTW по одному символу). Окружности приходят полилиниями.
 * Проверено на листах КОМПАС: барабан (966 линий, 772 символа), КЛ 1.02.00.008, Обечайка, Ребро.
 */

type Mat = [number, number, number, number, number, number];

function mul(a: Mat, b: Mat): Mat {
    return [
        a[0] * b[0] + a[1] * b[2], a[0] * b[1] + a[1] * b[3],
        a[2] * b[0] + a[3] * b[2], a[2] * b[1] + a[3] * b[3],
        a[4] * b[0] + a[5] * b[2] + b[4], a[4] * b[1] + a[5] * b[3] + b[5],
    ];
}

function app(m: Mat, x: number, y: number): [number, number] {
    return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export interface EmfSvg {
    svg: string;
    lines: number;
    texts: number;
}

export function emfToSvg(buffer: ArrayBuffer): EmfSvg {
    const bytes = new Uint8Array(buffer);
    const dv = new DataView(buffer);
    if (bytes.length < 88 || dv.getUint32(0, true) !== 1 || String.fromCharCode(...bytes.slice(40, 44)) !== ' EMF') {
        throw new Error('Не EMF-файл');
    }
    const bl = dv.getInt32(8, true), bt = dv.getInt32(12, true), br = dv.getInt32(16, true), bb = dv.getInt32(20, true);
    const vx = bl, vy = bt, vw = Math.max(1, br - bl + 1), vh = Math.max(1, bb - bt + 1);

    let W: Mat = [1, 0, 0, 1, 0, 0];
    let pos: [number, number] = [0, 0];
    let penColor = '#000';
    let penWidth = 1;
    const pens = new Map<number, { color: string; width: number }>();
    const fonts = new Map<number, number>();
    let fontHeight = 10;
    const lines: string[] = [];
    const texts: string[] = [];
    let nLines = 0, nTexts = 0;

    const colorOf = (cr: number) => `rgb(${cr & 0xff},${(cr >> 8) & 0xff},${(cr >> 16) & 0xff})`;
    const num = (v: number) => (Math.round(v * 1000) / 1000).toString();

    let o = 0;
    while (o + 8 <= bytes.length) {
        const type = dv.getUint32(o, true), size = dv.getUint32(o + 4, true);
        if (size < 8 || o + size > bytes.length) break;
        const p = o + 8; // payload start
        switch (type) {
            case 14: o = bytes.length; continue; // EOF
            case 35: W = [0, 1, 2, 3, 4, 5].map(i => dv.getFloat32(p + 4 * i, true)) as Mat; break; // SETWORLDTRANSFORM
            case 36: { // MODIFYWORLDTRANSFORM
                const x = [0, 1, 2, 3, 4, 5].map(i => dv.getFloat32(p + 4 * i, true)) as Mat;
                const mode = dv.getUint32(p + 24, true);
                if (mode === 1) W = [1, 0, 0, 1, 0, 0];
                else if (mode === 2) W = mul(x, W);
                else if (mode === 3) W = mul(W, x);
                else if (mode === 4) W = x;
                break;
            }
            case 38: { // CREATEPEN
                const h = dv.getUint32(p, true);
                const width = dv.getInt32(p + 8, true);
                pens.set(h, { color: colorOf(dv.getUint32(p + 16, true)), width: Math.max(0.5, width || 1) });
                break;
            }
            case 37: { // SELECTOBJECT
                const h = dv.getUint32(p, true);
                if (pens.has(h)) { penColor = pens.get(h)!.color; penWidth = pens.get(h)!.width; }
                if (fonts.has(h)) fontHeight = fonts.get(h)!;
                break;
            }
            case 82: { // EXTCREATEFONTINDIRECTW
                const h = dv.getUint32(p, true);
                const height = Math.abs(dv.getInt32(p + 4, true));
                fonts.set(h, height || 10);
                break;
            }
            case 27: pos = [dv.getInt32(p, true), dv.getInt32(p + 4, true)]; break; // MOVETOEX
            case 54: { // LINETO
                const x = dv.getInt32(p, true), y = dv.getInt32(p + 4, true);
                const a = app(W, pos[0], pos[1]), b = app(W, x, y);
                lines.push(`<line x1="${num(a[0])}" y1="${num(a[1])}" x2="${num(b[0])}" y2="${num(b[1])}" stroke="${penColor}" stroke-width="${num(penWidth)}"/>`);
                nLines++;
                pos = [x, y];
                break;
            }
            case 84: { // EXTTEXTOUTW
                const refX = dv.getInt32(p + 28, true), refY = dv.getInt32(p + 32, true);
                const n = dv.getUint32(p + 36, true), off = dv.getUint32(p + 40, true);
                if (n > 0 && off >= 8 && off - 8 + 2 * n <= size - 8) {
                    let s = '';
                    for (let i = 0; i < n; i++) s += String.fromCharCode(dv.getUint16(o + off + 2 * i, true));
                    const q = app(W, refX, refY);
                    texts.push(`<text x="${num(q[0])}" y="${num(q[1])}" font-size="${num(fontHeight)}" font-family="Arial,sans-serif" fill="${penColor}">${s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' } as Record<string, string>)[c])}</text>`);
                    nTexts++;
                }
                break;
            }
            default: break;
        }
        o += size;
    }
    if (!nLines && !nTexts) throw new Error('В EMF нет векторной геометрии');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vx} ${vy} ${vw} ${vh}" width="${vw}" height="${vh}"><rect x="${vx}" y="${vy}" width="${vw}" height="${vh}" fill="#fff"/><g fill="none" stroke-linecap="round">${lines.join('')}</g>${texts.join('')}</svg>`;
    return { svg, lines: nLines, texts: nTexts };
}
