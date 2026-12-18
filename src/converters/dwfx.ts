/**
 * DWFx → SVG.
 *
 * DWFx — это пакет XPS (ZIP с XML-страницами *.fpage). Страница описывает
 * векторные пути (Path), вложенные холсты (Canvas) с матрицами преобразования и
 * текст (Glyphs). Конвертер переводит их в SVG, который открывается просмотрщиком
 * изображений с масштабированием без потери качества.
 *
 * Ограничения: встроенные растровые заливки (ImageBrush) и шрифты, упакованные
 * в файл, не воспроизводятся — текст рисуется системным шрифтом.
 * Старый DWF (W2D, не XPS) не поддерживается.
 */
import { unzipSync } from 'fflate';

export interface DwfxResult {
    blob: Blob;
    pages: number;
    width: number;
    height: number;
    paths: number;
    texts: number;
}

const XML_TYPE = 'application/xml';

function parseMatrix(text: string | null): [number, number, number, number, number, number] | null {
    if (!text) return null;
    const nums = text
        .trim()
        .split(/[\s,]+/)
        .map(Number);
    if (nums.length !== 6 || nums.some((n) => Number.isNaN(n))) return null;
    return nums as [number, number, number, number, number, number];
}

/** Цвет XPS/WPF: #AARRGGBB или #RRGGBB → CSS-цвет. */
function cssColor(value: string | null | undefined): string | null {
    if (!value) return null;
    const v = value.trim();
    if (!v.startsWith('#')) return null;
    const hex = v.slice(1);
    if (hex.length === 8) {
        const a = parseInt(hex.slice(0, 2), 16) / 255;
        const r = parseInt(hex.slice(2, 4), 16);
        const g = parseInt(hex.slice(4, 6), 16);
        const b = parseInt(hex.slice(6, 8), 16);
        return `rgba(${r},${g},${b},${a.toFixed(3)})`;
    }
    if (hex.length === 6) return `#${hex}`;
    return null;
}

function attr(el: Element, name: string): string | null {
    return el.getAttribute(name);
}

/** Значение свойства: атрибут или дочерний элемент вида <Path.Fill><SolidColorBrush Color=…/></Path.Fill>. */
function brushColor(el: Element, prop: 'Fill' | 'Stroke'): string | null | undefined {
    const direct = attr(el, prop);
    if (direct !== null) {
        if (direct.startsWith('{')) return undefined; // ImageBrush и т.п.
        return cssColor(direct) ?? null;
    }
    for (const child of Array.from(el.children)) {
        if (child.localName === `${el.localName}.${prop}`) {
            const brush = child.firstElementChild;
            if (brush?.localName === 'SolidColorBrush') return cssColor(attr(brush, 'Color'));
            return undefined;
        }
    }
    return undefined;
}

/** Матрица трансформации элемента (атрибут RenderTransform или дочерний <El.RenderTransform>). */
function transformOf(el: Element): string {
    let m = parseMatrix(attr(el, 'RenderTransform'));
    if (!m) {
        for (const child of Array.from(el.children)) {
            if (child.localName === `${el.localName}.RenderTransform`) {
                const mt = child.firstElementChild;
                m = parseMatrix(mt ? attr(mt, 'Matrix') : null);
            }
        }
    }
    return m ? `matrix(${m.join(' ')})` : '';
}

interface Ctx {
    paths: number;
    texts: number;
}

function convertChildren(el: Element, ctx: Ctx): string {
    let out = '';
    for (const child of Array.from(el.children)) out += convertNode(child, ctx);
    return out;
}

function convertNode(el: Element, ctx: Ctx): string {
    const name = el.localName;
    if (name.includes('.')) return ''; // свойства вида Path.Fill — обработаны выше
    switch (name) {
        case 'Canvas': {
            const left = Number(attr(el, 'Canvas.Left') ?? 0) || 0;
            const top = Number(attr(el, 'Canvas.Top') ?? 0) || 0;
            const opacity = attr(el, 'Opacity');
            const t = [left || top ? `translate(${left} ${top})` : '', transformOf(el)].filter(Boolean).join(' ');
            const attrs = [t ? `transform="${t}"` : '', opacity ? `opacity="${opacity}"` : ''].filter(Boolean).join(' ');
            return `<g ${attrs}>${convertChildren(el, ctx)}</g>`;
        }
        case 'Path': {
            const dataAttr = attr(el, 'Data');
            let d = dataAttr;
            if (!d) {
                for (const child of Array.from(el.children)) {
                    if (child.localName === 'Path.Data') {
                        const geom = child.firstElementChild;
                        d = geom ? attr(geom, 'Figures') : null;
                    }
                }
            }
            if (!d) return '';
            // XPS-данные могут начинаться с признака заливки «F0»/«F1»
            d = d.replace(/^\s*F[01]\s*/, '');
            const fill = brushColor(el, 'Fill');
            const stroke = brushColor(el, 'Stroke');
            const sw = attr(el, 'StrokeThickness');
            const fillRule = attr(el, 'FillRule')?.toLowerCase() === 'evenodd' ? 'evenodd' : 'nonzero';
            const dash = attr(el, 'StrokeDashArray');
            const t = transformOf(el);
            const opacity = attr(el, 'Opacity');
            const parts = [`d="${escapeAttr(d)}"`];
            parts.push(fill === undefined || fill === null ? 'fill="none"' : `fill="${fill}"`);
            if (fill) parts.push(`fill-rule="${fillRule}"`);
            if (stroke) {
                parts.push(`stroke="${stroke}"`);
                parts.push(`stroke-width="${sw ?? 1}"`);
                parts.push('stroke-linejoin="round"', 'stroke-linecap="round"');
                if (dash) parts.push(`stroke-dasharray="${escapeAttr(dash.replace(/\s+/g, ' ').replace(/,/g, ' '))}"`);
            }
            if (t) parts.push(`transform="${t}"`);
            if (opacity) parts.push(`opacity="${opacity}"`);
            ctx.paths++;
            return `<path ${parts.join(' ')}/>`;
        }
        case 'Glyphs': {
            const text = attr(el, 'UnicodeString');
            if (!text) return '';
            const x = attr(el, 'OriginX') ?? '0';
            const y = attr(el, 'OriginY') ?? '0';
            const size = attr(el, 'FontRenderingEmSize') ?? '12';
            const fill = brushColor(el, 'Fill') ?? '#000000';
            const t = transformOf(el);
            ctx.texts++;
            return `<text x="${x}" y="${y}" font-size="${size}" font-family="DejaVu Sans, Arial, sans-serif" fill="${fill || '#000'}"${t ? ` transform="${t}"` : ''}>${escapeText(text)}</text>`;
        }
        default:
            return convertChildren(el, ctx);
    }
}

function escapeAttr(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function escapeText(s: string): string {
    return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function dwfxToSvg(buffer: ArrayBuffer): DwfxResult {
    let files: Record<string, Uint8Array>;
    try {
        files = unzipSync(new Uint8Array(buffer), { filter: (f) => /\.fpage$/i.test(f.name) });
    } catch {
        throw new Error('Файл не является ZIP-пакетом DWFx');
    }
    const pageNames = Object.keys(files)
        .filter((n) => /\.fpage$/i.test(n))
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    if (!pageNames.length) {
        throw new Error('В файле нет страниц DWFx. Старые DWF (W2D) не поддерживаются — сохраните из Design Review как DWFx, PDF или DXF.');
    }

    const ctx: Ctx = { paths: 0, texts: 0 };
    const parser = new DOMParser();
    const pages: { width: number; height: number; body: string }[] = [];
    for (const name of pageNames) {
        const xml = parser.parseFromString(new TextDecoder('utf-8').decode(files[name]), XML_TYPE);
        const root = xml.documentElement;
        if (!root || root.localName !== 'FixedPage') continue;
        const width = Number(attr(root, 'Width')) || 816;
        const height = Number(attr(root, 'Height')) || 1056;
        pages.push({ width, height, body: convertChildren(root, ctx) });
    }
    if (!pages.length) throw new Error('Не удалось прочитать страницы DWFx');

    const gap = 24;
    const width = Math.max(...pages.map((p) => p.width));
    const totalHeight = pages.reduce((sum, p) => sum + p.height, 0) + gap * (pages.length - 1);
    let y = 0;
    let body = '';
    for (const p of pages) {
        body += `<g transform="translate(0 ${y})"><rect x="0" y="0" width="${p.width}" height="${p.height}" fill="#ffffff"/>${p.body}</g>`;
        y += p.height + gap;
    }
    const svg =
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalHeight}" viewBox="0 0 ${width} ${totalHeight}">` +
        `<rect width="100%" height="100%" fill="#ffffff"/>${body}</svg>`;
    const blob = new Blob([svg], { type: 'image/svg+xml' });
    return { blob, pages: pages.length, width, height: totalHeight, paths: ctx.paths, texts: ctx.texts };
}
