/**
 * TIFF-просмотр: страницы многостраничного файла и слои Photoshop (тег 37724).
 * Слои переключаются галочками; основное изображение совпадает с видимыми слоями.
 */
import UTIF from 'utif';
import { compositeLayers, readPsdLayers, type PsdLayerRecord } from '../lib/tiff-layers';
import { ImageViewer } from './image';
import type { ViewerHandle } from './types';

interface PageData {
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
    layers: PsdLayerRecord[] | null;
}

export async function openTiffLayers(
    host: HTMLElement,
    buffer: ArrayBuffer,
    name: string,
    size: number,
    objectUrl: (blob: Blob) => string,
    onStatus: (text: string) => void,
): Promise<ViewerHandle> {
    const ifds = UTIF.decode(buffer);
    if (!ifds.length) throw new Error('Не удалось прочитать TIFF: в файле нет изображений');

    const pageCache = new Map<number, PageData>();
    const decodePage = async (index: number): Promise<PageData> => {
        const cached = pageCache.get(index);
        if (cached) return cached;
        const ifd = ifds[index];
        UTIF.decodeImage(buffer, ifd, ifds);
        const rgba = new Uint8ClampedArray(UTIF.toRGBA8(ifd));
        const layerSet = await readPsdLayers(ifd.t37724 as Uint8Array | undefined, ifd.width, ifd.height);
        const data: PageData = {
            width: ifd.width,
            height: ifd.height,
            rgba,
            layers: layerSet && layerSet.layers.length ? layerSet.layers : null,
        };
        pageCache.set(index, data);
        return data;
    };

    onStatus('Декодирование TIFF…');
    let pageIndex = 0;
    let page = await decodePage(pageIndex);
    let visibility: boolean[] = page.layers ? page.layers.map((l) => l.visible) : [];

    const toUrl = async (data: Uint8ClampedArray, width: number, height: number): Promise<string> => {
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Браузер не смог создать канвас для TIFF');
        ctx.putImageData(new ImageData(new Uint8ClampedArray(data), width, height), 0, 0);
        const blob = await new Promise<Blob>((resolve, reject) =>
            canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Не удалось сохранить PNG'))), 'image/png'),
        );
        return objectUrl(blob);
    };

    const initialUrl = await toUrl(page.rgba, page.width, page.height);
    const viewer = new ImageViewer(host, initialUrl, name, size, ifds.length > 1 ? `Страниц: ${ifds.length}` : undefined);

    // Панель управления: страницы и слои
    const panel = document.createElement('div');
    panel.className = 'tiff-panel';
    panel.style.cssText =
        'position:absolute;top:12px;left:12px;z-index:11;background:rgba(15,23,42,0.94);border:1px solid #334155;border-radius:8px;padding:10px 12px;color:#e2e8f0;font-size:13px;min-width:220px;max-height:70%;overflow:auto;';
    host.appendChild(panel);

    const render = async () => {
        if (page.layers) {
            const data = compositeLayers(page.layers, page.width, page.height, visibility);
            viewer.setSource(await toUrl(data, page.width, page.height));
        } else {
            viewer.setSource(await toUrl(page.rgba, page.width, page.height));
        }
    };

    const build = () => {
        panel.innerHTML = '';
        if (ifds.length > 1) {
            const row = document.createElement('div');
            row.style.cssText = 'display:flex;align-items:center;gap:8px;margin-bottom:8px;';
            const label = document.createElement('span');
            label.textContent = `Страница ${pageIndex + 1} / ${ifds.length}`;
            const prev = document.createElement('button');
            prev.className = 'btn btn-ghost';
            prev.textContent = '‹';
            prev.disabled = pageIndex === 0;
            prev.onclick = () => switchPage(pageIndex - 1);
            const next = document.createElement('button');
            next.className = 'btn btn-ghost';
            next.textContent = '›';
            next.disabled = pageIndex === ifds.length - 1;
            next.onclick = () => switchPage(pageIndex + 1);
            row.append(prev, label, next);
            panel.appendChild(row);
        }
        if (page.layers) {
            const title = document.createElement('div');
            title.style.cssText = 'font-weight:600;margin-bottom:4px;color:#94a3b8;';
            title.textContent = `Слои (${page.layers.length})`;
            panel.appendChild(title);
            page.layers.forEach((layer, index) => {
                const line = document.createElement('label');
                line.style.cssText = 'display:flex;align-items:center;gap:8px;padding:3px 0;cursor:pointer;';
                const box = document.createElement('input');
                box.type = 'checkbox';
                box.checked = visibility[index];
                box.onchange = async () => {
                    visibility[index] = box.checked;
                    await render();
                };
                const text = document.createElement('span');
                text.textContent = layer.name || `Слой ${index + 1}`;
                line.append(box, text);
                panel.appendChild(line);
            });
        } else {
            const note = document.createElement('div');
            note.style.cssText = 'color:#94a3b8;';
            note.textContent = 'Слоёв Photoshop в файле нет';
            panel.appendChild(note);
        }
    };

    const switchPage = async (index: number) => {
        if (index < 0 || index >= ifds.length) return;
        pageIndex = index;
        page = await decodePage(index);
        visibility = page.layers ? page.layers.map((l) => l.visible) : [];
        build();
        await render();
    };

    build();
    return viewer;
}
