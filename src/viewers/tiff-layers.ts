/**
 * TIFF-просмотр: страницы многостраничного файла, слои Photoshop (тег 37724) с режимами наложения
 * и все доступные метаданные (теги, XMP, ресурсы Photoshop, ICC).
 */
import UTIF from 'utif';
import { readPsdLayers, type PsdLayerRecord } from '../lib/tiff-layers';
import {
    iccDescriptionFromBytes,
    parseImageResources,
    parseXmp,
    TIFF_COMPRESSION,
    TIFF_PHOTOMETRIC,
    TIFF_TAG_NAMES,
} from '../lib/metadata.js';
import { openLayeredDocument, xmpSections, type LayerItem, type LayeredPage, type MetaRow, type MetaSection } from './layered';
import type { ViewerHandle } from './types';

type Ifd = Record<string, unknown> & { width: number; height: number };

const BINARY_TAGS = new Set([700, 34377, 37724, 34675, 33723, 34665, 34853, 42112, 42113]);

/** Значение тега в читаемом виде. Массивы из больших блоков сводятся к размеру. */
function tagText(tag: number, raw: unknown): string {
    // UTIF отдаёт скалярные теги массивом из одного элемента: сводим к числу до сопоставления названий
    const scalarTag = !BINARY_TAGS.has(tag) && Array.isArray(raw) && raw.length === 1;
    const value = scalarTag ? raw[0] : raw;
    if (typeof value === 'string') return value.replace(/\0+$/, '').trim() || '—';
    if (typeof value === 'number') {
        if (tag === 259) return TIFF_COMPRESSION[value] ?? `код ${value}`;
        if (tag === 262) return TIFF_PHOTOMETRIC[value] ?? `код ${value}`;
        return String(value);
    }
    if (Array.isArray(value) || ArrayBuffer.isView(value)) {
        const arr = Array.from(value as ArrayLike<number>);
        if (BINARY_TAGS.has(tag)) return `${arr.length} байт`;
        if (arr.length > 16) return `${arr.length} значений`;
        return arr.join(', ');
    }
    return String(value);
}

function bytesOf(value: unknown): Uint8Array | null {
    if (value instanceof Uint8Array) return value;
    if (Array.isArray(value)) return Uint8Array.from(value as number[]);
    if (typeof value === 'string') return new TextEncoder().encode(value);
    return null;
}

/** Ширина/высота страницы: UTIF заполняет width/height только после декодирования, берём и теги. */
function dimension(ifd: Ifd, key: 'width' | 'height'): number {
    if (typeof ifd[key] === 'number') return ifd[key] as number;
    const tag = ifd[key === 'width' ? 't256' : 't257'];
    if (Array.isArray(tag)) return Number(tag[0]);
    return Number(tag ?? 0);
}

/** Все теги IFD, отсортированные по номеру. */
function tagRows(ifd: Ifd): MetaRow[] {
    const nums = Object.keys(ifd)
        .filter((k) => /^t\d+$/.test(k))
        .map((k) => Number(k.slice(1)))
        .sort((a, b) => a - b);
    return nums.map((n) => ({
        label: `${n} · ${TIFF_TAG_NAMES[n] ?? 'Тег'}`,
        value: tagText(n, ifd[`t${n}`]),
        mono: true,
    }));
}

export async function openTiffLayers(
    host: HTMLElement,
    buffer: ArrayBuffer,
    name: string,
    size: number,
    objectUrl: (blob: Blob) => string,
    onStatus: (text: string) => void,
): Promise<ViewerHandle> {
    onStatus('Декодирование TIFF…');
    const ifds = UTIF.decode(buffer) as Ifd[];
    if (!ifds.length) throw new Error('Не удалось прочитать TIFF: в файле нет изображений');

    const first = ifds[0];
    const xmpText = (() => {
        const bytes = bytesOf(first.t700);
        return bytes ? new TextDecoder('utf-8').decode(bytes) : null;
    })();
    const xmp = parseXmp(xmpText);
    const softwareTag = typeof first.t305 === 'string' ? first.t305 : null;

    const unit = first.t296 === 2 ? 'dpi' : first.t296 === 3 ? 'dpcm' : '';
    const resX = first.t282 as number | undefined;
    const resY = first.t283 as number | undefined;
    const fileRows: MetaRow[] = [
        { label: 'Формат', value: 'TIFF' },
        { label: 'Страниц', value: String(ifds.length) },
        { label: 'Размер (стр. 1)', value: `${dimension(first, 'width')} × ${dimension(first, 'height')} px` },
        { label: 'Сжатие', value: tagText(259, first.t259) },
        { label: 'Фотометрия', value: tagText(262, first.t262) },
        { label: 'Бит на канал', value: tagText(258, first.t258) },
        { label: 'Каналов', value: String(first.t277 ?? 1) },
    ];
    if (resX) fileRows.push({ label: 'Разрешение', value: `${Math.round(resX)} × ${Math.round(resY ?? resX)} ${unit}`.trim() });
    for (const [tag, label] of [[271, 'Производитель'], [272, 'Модель'], [305, 'Программа'], [306, 'Дата'], [315, 'Автор'], [33432, 'Копирайт'], [270, 'Описание']] as const) {
        const v = first[`t${tag}`];
        if (v !== undefined && v !== null && tagText(tag, v) !== '—') fileRows.push({ label, value: tagText(tag, v) });
    }
    const fileSections: MetaSection[] = [{ title: 'Файл', rows: fileRows }];
    fileSections.push(...xmpSections(xmp, softwareTag));
    fileSections.push({ title: `Теги TIFF (стр. 1)`, rows: tagRows(first) });

    const pageCache = new Map<number, LayeredPage>();
    const loadPage = async (index: number): Promise<LayeredPage> => {
        const cached = pageCache.get(index);
        if (cached) return cached;
        const ifd = ifds[index];
        UTIF.decodeImage(buffer, ifd, ifds);
        const main = new Uint8ClampedArray(UTIF.toRGBA8(ifd));
        const set = await readPsdLayers(ifd.t37724 as Uint8Array | undefined, ifd.width, ifd.height);
        const records: PsdLayerRecord[] = set && set.layers.length ? set.layers : [];
        const layers: LayerItem[] | null = records.length
            ? records.map((r) => ({
                name: r.name,
                kind: 'pixel',
                depth: 0,
                parent: -1,
                visible: r.visible,
                opacity: r.opacity,
                blend: r.blend,
                hasMask: false,
                effects: false,
                top: r.top,
                left: r.left,
                w: r.w,
                h: r.h,
                rgba: r.rgba,
            }))
            : null;
        const pageSections: MetaSection[] = [];
        const rows: MetaRow[] = [
            { label: 'Размер', value: `${dimension(ifd, 'width')} × ${dimension(ifd, 'height')} px` },
            { label: 'Слоёв Photoshop', value: String(records.length) },
        ];
        const irb = bytesOf(ifd.t34377);
        if (irb) {
            const resources = parseImageResources(irb);
            rows.push({ label: 'Ресурсы Photoshop', value: `${resources.length} (ID: ${resources.map((r) => r.id).join(', ')})`, mono: true });
        }
        const icc = bytesOf(ifd.t34675);
        if (icc) rows.push({ label: 'Профиль ICC', value: iccDescriptionFromBytes(icc) ?? `есть, ${icc.length} байт` });
        if (ifd.t330) rows.push({ label: 'Вложенные IFD', value: tagText(330, ifd.t330), mono: true });
        pageSections.push({ title: `Страница ${index + 1}`, rows });

        const notes: string[] = [];
        if (layers) {
            notes.push('Слои из блока Photoshop (тег 37724): учтены видимость, непрозрачность и режимы наложения. Маски и эффекты не учитываются.');
        }
        const page: LayeredPage = {
            width: dimension(ifd, 'width'),
            height: dimension(ifd, 'height'),
            main,
            layers,
            pageSections,
            notes,
        };
        pageCache.set(index, page);
        return page;
    };

    // Сверка выполняется в общем вьюере: основное изображение против сборки слоёв
    return openLayeredDocument(
        host,
        { pageCount: ifds.length, fileSections, loadPage },
        name,
        size,
        objectUrl,
        onStatus,
    );
}
