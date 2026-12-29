/**
 * Просмотр PSD и PSB: слои с группами, режимами наложения и видимостью, встроенный композит,
 * метаданные файла (XMP, история сохранений, ресурсы Photoshop, ICC, разрешение).
 */
import { readPsd, type PsdChannelBlock } from '../lib/psd.js';
import { compositeStack } from '../lib/blend.js';
import { parseXmp } from '../lib/metadata.js';
import { openLayeredDocument, xmpSections, type LayerItem, type LayeredPage, type MetaSection } from './layered';
import type { ViewerHandle } from './types';

const COMPRESSION_NAMES: Record<number, string> = { 0: 'Без сжатия', 1: 'RLE (PackBits)', 2: 'ZIP', 3: 'ZIP с предсказателем' };

export async function openPsd(
    host: HTMLElement,
    buffer: ArrayBuffer,
    name: string,
    size: number,
    objectUrl: (blob: Blob) => string,
    onStatus: (text: string) => void,
): Promise<ViewerHandle> {
    onStatus('Разбор PSD…');
    const doc = await readPsd(new Uint8Array(buffer));
    if (!doc.supported) {
        throw new Error(`Цветовой режим «${doc.colorModeName}» (${doc.depth} бит) пока не поддерживается. Поддерживаются RGB и Grayscale 8/16 бит.`);
    }

    const xmp = parseXmp(doc.xmpText);
    const layerCount = doc.layers.filter((l) => l.kind !== 'group').length;
    const groupCount = doc.layers.filter((l) => l.kind === 'group').length;

    const fileRows = [
        { label: 'Формат', value: doc.psb ? 'PSB (большой формат)' : 'PSD' },
        { label: 'Размер', value: `${doc.width} × ${doc.height} px` },
        { label: 'Цветовой режим', value: doc.colorModeName },
        { label: 'Глубина', value: `${doc.depth} бит на канал, каналов: ${doc.channels}` },
        {
            label: 'Сжатие композита',
            value: doc.compositeCompression !== null ? (COMPRESSION_NAMES[doc.compositeCompression] ?? String(doc.compositeCompression)) : '—',
        },
        {
            label: 'Разрешение',
            value: doc.resolution ? `${Math.round(doc.resolution.hDpi)} × ${Math.round(doc.resolution.vDpi)} dpi` : '—',
        },
        {
            label: 'Профиль ICC',
            value: doc.icc ? (doc.icc.description ?? `есть, ${doc.icc.size} байт`) : 'нет',
        },
        { label: 'Слоёв', value: `${layerCount}${groupCount ? `, групп: ${groupCount}` : ''}` },
        { label: 'Ресурсов Photoshop', value: String(doc.resources.length) },
    ];
    const fileSections: MetaSection[] = [{ title: 'Файл', rows: fileRows }];
    fileSections.push(...xmpSections(xmp));
    fileSections.push({
        title: 'Ресурсы Photoshop',
        rows: doc.resources.map((r) => ({ label: String(r.id), value: `${r.name}, ${r.size} байт` })),
    });
    if (doc.compositeError) {
        fileSections.push({ title: 'Предупреждения', rows: [{ label: 'Композит', value: doc.compositeError }] });
    }

    const layerItems: LayerItem[] = doc.layers.map((rec: PsdChannelBlock) => ({
        name: rec.name,
        kind: rec.kind === 'group' ? 'group' : rec.smart ? 'smart' : rec.kind === 'text' ? 'text' : 'pixel',
        depth: rec.depth ?? 0,
        parent: rec.parent ?? -1,
        visible: rec.visible,
        opacity: rec.opacity,
        blend: rec.blend,
        hasMask: rec.hasMask,
        effects: rec.effects,
        top: rec.top ?? 0,
        left: rec.left ?? 0,
        w: rec.w ?? 0,
        h: rec.h ?? 0,
        rgba: rec.rgba ?? null,
    }));

    const notes: string[] = [];
    if (layerItems.some((l) => l.hasMask)) notes.push('Маски слоёв в сборку не входят; в сверке они могут давать расхождение.');
    if (layerItems.some((l) => l.effects)) notes.push('Эффекты слоёв (тени, обводка и т. п.) в сборку не входят.');
    if (layerItems.some((l) => l.kind === 'text')) notes.push('Текстовые слои показаны растровой частью, редактируемого текста нет.');
    if (layerItems.some((l) => l.kind === 'smart')) notes.push('Смарт-объекты показаны их растровой копией.');
    if (layerItems.some((l) => l.kind === 'group')) notes.push('Группы учитываются по видимости; непрозрачность и режим групп не применяются.');

    const page: LayeredPage = {
        width: doc.width,
        height: doc.height,
        main: doc.composite ?? new Uint8ClampedArray(doc.width * doc.height * 4),
        layers: layerItems.length ? layerItems : null,
        pageSections: [],
        notes,
    };
    if (!doc.composite) {
        // Композит не прочитан: показываем сборку слоёв, а сверка будет пустой
        page.main = compositeStack(
            layerItems.filter((l) => l.kind !== 'group' && l.visible && l.rgba).map((l) => ({
                rgba: l.rgba as Uint8ClampedArray, w: l.w, h: l.h, top: l.top, left: l.left, opacity: l.opacity, blend: l.blend,
            })),
            doc.width,
            doc.height,
        );
        notes.push('Встроенный композит не прочитан: показана сборка слоёв, сверка с файлом не выполнена.');
    }

    return openLayeredDocument(
        host,
        { pageCount: 1, fileSections, loadPage: async () => page },
        name,
        size,
        objectUrl,
        onStatus,
    );
}
