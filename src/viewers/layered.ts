/**
 * Общий просмотрщик многослойных растровых файлов (PSD, PSB, TIFF с данными Photoshop).
 * Вкладки: «Слои» (видимость, группы, режимы наложения), «Метаданные» (файл, XMP, история, теги),
 * «Проверка» (сверка встроенного композита со сборкой слоёв и список ограничений).
 * Страницы (многостраничный TIFF) переключаются кнопками.
 */
import { blendLabel, compareRgba, compositeStack } from '../lib/blend.js';
import { ImageViewer } from './image';
import type { ViewerHandle } from './types';

export interface MetaRow {
    label: string;
    value: string;
    mono?: boolean;
}

export interface MetaSection {
    title: string;
    rows: MetaRow[];
}

export interface LayerItem {
    name: string;
    kind: 'pixel' | 'group' | 'text' | 'smart';
    depth: number;
    /** индекс записи группы в layers или -1 */
    parent: number;
    visible: boolean;
    opacity: number;
    blend: string;
    hasMask: boolean;
    effects: boolean;
    top: number;
    left: number;
    w: number;
    h: number;
    rgba: Uint8ClampedArray | null;
}

export interface LayeredPage {
    width: number;
    height: number;
    /** основное изображение (для PSD — встроенный композит, для TIFF — основная картинка) */
    main: Uint8ClampedArray;
    layers: LayerItem[] | null;
    /** сведения о странице (для вкладки «Метаданные») */
    pageSections: MetaSection[];
    /** предупреждения о том, что не учтено при сборке слоёв */
    notes: string[];
}

export interface LayeredSource {
    pageCount: number;
    /** сведения о файле в целом */
    fileSections: MetaSection[];
    loadPage(index: number): Promise<LayeredPage>;
}

const PANEL_STYLE =
    'position:absolute;top:12px;left:12px;z-index:11;background:rgba(15,23,42,0.94);border:1px solid #334155;' +
    'border-radius:8px;padding:10px 12px;color:#e2e8f0;font-size:13px;width:300px;max-height:72%;overflow:auto;';

function el<K extends keyof HTMLElementTagNameMap>(tag: K, css: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (css) node.style.cssText = css;
    if (text !== undefined) node.textContent = text;
    return node;
}

function percent(opacity: number): string {
    return `${Math.round((opacity / 255) * 100)}%`;
}

function metaTable(sections: MetaSection[]): HTMLElement {
    const wrap = el('div', 'display:flex;flex-direction:column;gap:10px;');
    for (const section of sections) {
        if (!section.rows.length) continue;
        wrap.appendChild(el('div', 'font-weight:600;color:#94a3b8;', section.title));
        const table = el('div', 'display:grid;grid-template-columns:auto 1fr;gap:3px 10px;');
        for (const row of section.rows) {
            const label = el('div', 'color:#94a3b8;white-space:nowrap;', row.label);
            const value = el(
                'div',
                `word-break:break-word;${row.mono ? 'font-family:ui-monospace,monospace;font-size:12px;' : ''}`,
                row.value,
            );
            table.append(label, value);
        }
        wrap.appendChild(table);
    }
    return wrap;
}

export async function openLayeredDocument(
    host: HTMLElement,
    source: LayeredSource,
    name: string,
    size: number,
    objectUrl: (blob: Blob) => string,
    onStatus: (text: string) => void,
): Promise<ViewerHandle> {
    const toUrl = async (data: Uint8ClampedArray, width: number, height: number): Promise<string> => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Браузер не смог создать канвас');
        ctx.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
        const blob = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Не удалось сохранить PNG'))), 'image/png'),
        );
        return objectUrl(blob);
    };

    onStatus('Разбор файла…');
    let pageIndex = 0;
    let page = await source.loadPage(0);
    let visibility: boolean[] = page.layers ? page.layers.map((l) => l.visible) : [];

    const initialUrl = await toUrl(page.main, page.width, page.height);
    const viewer = new ImageViewer(
        host,
        initialUrl,
        name,
        size,
        source.pageCount > 1 ? `Страниц: ${source.pageCount}` : undefined,
    );

    const panel = el('div', PANEL_STYLE);
    panel.className = 'tiff-panel';
    host.appendChild(panel);

    let tab: 'layers' | 'meta' | 'check' = 'layers';
    let check: { text: string; ok: boolean; details: string[] } | null = null;

    /** Слой виден, если он сам и все его группы включены. */
    const effectiveVisible = (layers: LayerItem[], index: number): boolean => {
        let i = index;
        while (i >= 0) {
            if (!visibility[i]) return false;
            i = layers[i].parent;
        }
        return true;
    };

    const stackOf = (layers: LayerItem[]) =>
        layers
            .map((l, i) => ({ l, i }))
            .filter(({ l, i }) => l.kind !== 'group' && l.rgba && effectiveVisible(layers, i))
            .map(({ l }) => ({
                rgba: l.rgba as Uint8ClampedArray,
                w: l.w,
                h: l.h,
                top: l.top,
                left: l.left,
                opacity: l.opacity,
                blend: l.blend,
            }));

    /** Сверка: встроенный композит против сборки слоёв при исходной видимости. */
    const runCheck = (p: LayeredPage) => {
        if (!p.layers) {
            check = null;
            return;
        }
        const stacked = compositeStack(stackOf(p.layers), p.width, p.height);
        const cmp = compareRgba(stacked, p.main);
        const pixelLayers = p.layers.filter((l) => l.kind !== 'group').length;
        const groups = p.layers.filter((l) => l.kind === 'group').length;
        const blends = Array.from(new Set(p.layers.filter((l) => l.kind !== 'group').map((l) => blendLabel(l.blend))));
        const same = cmp.max <= 1 && cmp.badPercent < 0.01;
        check = {
            ok: same,
            text: same
                ? 'Сборка слоёв совпадает с основным изображением'
                : `Расхождение: макс. ${cmp.max} ед., пикселей с отличием > 2: ${cmp.badPercent.toFixed(2)}%`,
            details: [
                `Пиксельных слоёв: ${pixelLayers}${groups ? `, групп: ${groups}` : ''}`,
                `Режимы наложения: ${blends.join(', ')}`,
                `Средняя разница: ${cmp.mean.toFixed(3)} ед., максимальная: ${cmp.max}`,
                ...p.notes,
            ],
        };
    };

    const render = async () => {
        if (page.layers) {
            const data = compositeStack(stackOf(page.layers), page.width, page.height);
            viewer.setSource(await toUrl(data, page.width, page.height));
        } else {
            viewer.setSource(await toUrl(page.main, page.width, page.height));
        }
    };

    const tabs = el('div', 'display:flex;gap:4px;margin-bottom:8px;');
    const body = el('div', '');
    const pager = el('div', 'display:flex;align-items:center;gap:8px;margin-bottom:8px;');

    const buildTabs = () => {
        tabs.innerHTML = '';
        const names: [typeof tab, string][] = [['layers', 'Слои'], ['meta', 'Метаданные'], ['check', 'Проверка']];
        for (const [id, label] of names) {
            const b = el(
                'button',
                `padding:4px 10px;border-radius:6px;border:1px solid ${tab === id ? '#38bdf8' : '#334155'};` +
                    `background:${tab === id ? '#0c4a6e' : 'transparent'};color:#e2e8f0;cursor:pointer;font-size:12px;`,
                label,
            );
            b.onclick = () => {
                tab = id;
                build();
            };
            tabs.appendChild(b);
        }
    };

    const buildPager = () => {
        pager.innerHTML = '';
        if (source.pageCount <= 1) return;
        const prev = el('button', 'padding:2px 8px;cursor:pointer;', '‹');
        const next = el('button', 'padding:2px 8px;cursor:pointer;', '›');
        prev.disabled = pageIndex === 0;
        next.disabled = pageIndex === source.pageCount - 1;
        prev.onclick = () => switchPage(pageIndex - 1);
        next.onclick = () => switchPage(pageIndex + 1);
        pager.append(prev, el('span', '', `Страница ${pageIndex + 1} / ${source.pageCount}`), next);
    };

    const buildLayers = () => {
        body.innerHTML = '';
        if (!page.layers) {
            body.appendChild(el('div', 'color:#94a3b8;', 'Слоёв в этом файле нет'));
            return;
        }
        const layers = page.layers;
        const bulk = el('div', 'display:flex;gap:6px;margin-bottom:6px;');
        const all = el('button', 'padding:2px 8px;cursor:pointer;', 'Все');
        const none = el('button', 'padding:2px 8px;cursor:pointer;', 'Ни одного');
        all.onclick = async () => { visibility = visibility.map(() => true); buildLayers(); await render(); };
        none.onclick = async () => { visibility = visibility.map(() => false); buildLayers(); await render(); };
        bulk.append(all, none);
        body.appendChild(bulk);
        body.appendChild(el('div', 'color:#94a3b8;margin-bottom:6px;', `Слоёв: ${layers.length}`));
        // Показываем сверху вниз (как в Photoshop): от последнего в файле к первому
        for (let i = layers.length - 1; i >= 0; i--) {
            const layer = layers[i];
            const row = el('div', `padding:3px 0 3px ${layer.depth * 14}px;border-bottom:1px solid #1e293b;`);
            const line = el('label', 'display:flex;align-items:center;gap:8px;cursor:pointer;');
            const box = el('input', '');
            box.type = 'checkbox';
            box.checked = visibility[i];
            box.onchange = async () => {
                visibility[i] = box.checked;
                const dim = !effectiveVisible(layers, i);
                meta.style.opacity = dim ? '0.5' : '1';
                await render();
            };
            const title = el('span', `font-weight:${layer.kind === 'group' ? 600 : 400};`, layer.name || `Слой ${i + 1}`);
            line.append(box, title);
            row.appendChild(line);
            const meta = el('div', 'color:#94a3b8;font-size:11px;padding-left:24px;');
            const bits: string[] = [];
            if (layer.kind === 'group') bits.push('группа');
            else bits.push(`${blendLabel(layer.blend)} · ${percent(layer.opacity)}`);
            if (layer.kind === 'text') bits.push('текст');
            if (layer.kind === 'smart') bits.push('смарт-объект');
            if (layer.hasMask) bits.push('маска');
            if (layer.effects) bits.push('эффекты');
            if (layer.kind !== 'group') bits.push(`${layer.w}×${layer.h} @ ${layer.left},${layer.top}`);
            meta.textContent = bits.join(' · ');
            meta.style.opacity = effectiveVisible(layers, i) ? '1' : '0.5';
            row.appendChild(meta);
            body.appendChild(row);
        }
    };

    const buildMeta = () => {
        body.innerHTML = '';
        body.appendChild(metaTable(source.fileSections));
        body.appendChild(el('div', 'height:10px;'));
        body.appendChild(metaTable(page.pageSections));
    };

    const buildCheck = () => {
        body.innerHTML = '';
        if (!check) {
            body.appendChild(el('div', 'color:#94a3b8;', 'Сверка нужна только для файлов со слоями'));
            return;
        }
        const c = check as { text: string; ok: boolean; details: string[] };
        body.appendChild(el('div', `font-weight:600;color:${c.ok ? '#4ade80' : '#fbbf24'};margin-bottom:6px;`, c.text));
        for (const line of c.details) body.appendChild(el('div', 'color:#cbd5e1;margin-bottom:4px;', line));
    };

    const build = () => {
        buildTabs();
        buildPager();
        panel.innerHTML = '';
        panel.append(tabs, pager, body);
        if (tab === 'layers') buildLayers();
        else if (tab === 'meta') buildMeta();
        else buildCheck();
    };

    const switchPage = async (index: number) => {
        if (index < 0 || index >= source.pageCount) return;
        pageIndex = index;
        page = await source.loadPage(index);
        visibility = page.layers ? page.layers.map((l) => l.visible) : [];
        runCheck(page);
        build();
        await render();
    };

    runCheck(page);
    build();
    await render();
    return viewer;
}

/** Разделы вкладки «Метаданные» из XMP: программа, даты, история сохранений, все поля. */
export function xmpSections(
    xmp: {
        fields: { label: string; value: string; key: string }[];
        history: { action: string | null; when: string | null; software: string | null; changed: string | null; parameters?: string | null }[];
    },
    fallbackSoftware?: string | null,
): MetaSection[] {
    const sections: MetaSection[] = [];
    const get = (key: string) => xmp.fields.find((f) => f.key === key)?.value;
    const lastSoftware = [...xmp.history].reverse().find((h) => h.software)?.software ?? null;
    const software = get('xmp:CreatorTool') ?? fallbackSoftware ?? lastSoftware;
    const summary: MetaRow[] = [];
    if (software) {
        summary.push({
            label: 'Программа',
            value: get('xmp:CreatorTool') ? software : `${software} (из истории сохранений)`,
        });
    }
    if (get('xmp:CreateDate')) summary.push({ label: 'Создан', value: get('xmp:CreateDate') as string, mono: true });
    if (get('xmp:ModifyDate')) summary.push({ label: 'Изменён', value: get('xmp:ModifyDate') as string, mono: true });
    if (get('dc:creator')) summary.push({ label: 'Автор', value: get('dc:creator') as string });
    if (get('dc:rights')) summary.push({ label: 'Права', value: get('dc:rights') as string });
    if (summary.length) sections.push({ title: 'Программа и даты', rows: summary });

    if (xmp.history.length) {
        const rows: MetaRow[] = [{ label: 'Сохранений', value: String(xmp.history.length) }];
        xmp.history.forEach((h, i) => {
            const what = h.action ?? '—';
            const value = [h.when, what, h.software, h.parameters].filter(Boolean).join(' · ');
            rows.push({ label: `#${i + 1}`, value, mono: false });
        });
        sections.push({ title: 'История сохранений (XMP)', rows });
    }
    if (xmp.fields.length) {
        sections.push({
            title: 'XMP: все поля',
            rows: xmp.fields.map((f) => ({ label: f.label, value: f.value, mono: f.key.includes(':') && /ID|Date|Rating/.test(f.key) })),
        });
    }
    return sections;
}
