/**
 * Просмотр 2D-чертежей DXF (а также DWG, предварительно сконвертированного в DXF).
 * Рендеринг — dxf-viewer на three.js: слои, блоки, размеры, текст, штриховки.
 */
import * as THREE from 'three';
import { DxfViewer } from 'dxf-viewer';
import { DXF_FONTS } from '../lib/wasm';
import { INSUNITS } from '../formats';
import { downloadBlob, formatLength, formatNumber } from '../lib/utils';
import type { LayerItem, MetaItem, PanelSection, ToolButton, ViewerHandle } from './types';
import { SnapIndex } from './snap';
import { Ruler2D } from './ruler2d';

export interface DxfOpenOptions {
    url: string;
    onStatus(text: string, progress?: number): void;
    /** Дополнительные свойства, известные до/после загрузки (например, версия DWG) */
    extraMeta?: MetaItem[];
}

export class Dxf2DViewer implements ViewerHandle {
    private viewer: DxfViewer;
    private container: HTMLElement;
    private checkerboard = false;
    private layersVisible = new Map<string, boolean>();
    private extraMeta: MetaItem[];
    private dxf: any = null;
    private loadMs = 0;
    private disposed = false;
    private coordCallback: ((coords: { x: number; y: number } | null) => void) | null = null;
    private ruler: Ruler2D | null = null;
    private snapIndex: SnapIndex | null = null;
    private snapIndexVersion = -1;
    private layerVersion = 0;
    private updateCallback: (() => void) | null = null;

    private constructor(container: HTMLElement, extraMeta: MetaItem[]) {
        this.container = container;
        this.extraMeta = extraMeta;
        this.viewer = new DxfViewer(container, {
            autoResize: true,
            antialias: true,
            clearColor: new THREE.Color('#0d1117'),
            clearAlpha: 1,
            // корректировка цветов, чтобы чёрные/белые линии были видны на тёмном фоне
            blackWhiteInversion: true,
            colorCorrection: true,
            preserveDrawingBuffer: true,
            pointerMoveEvent: true,
            retainParsedDxf: true,
            sceneOptions: { arcTessellationAngle: (5 / 180) * Math.PI, minArcTessellationSubdivisions: 12 },
        });

        this.viewer.Subscribe('pointermove', (event: { sceneCoord?: { x: number; y: number } }) => {
            if (!this.coordCallback) return;
            const coord = event?.sceneCoord;
            if (!coord) {
                this.coordCallback(null);
                return;
            }
            const origin = this.viewer.GetOrigin();
            this.coordCallback({ x: coord.x + origin.x, y: coord.y + origin.y });
        });
    }

    static async open(container: HTMLElement, options: DxfOpenOptions): Promise<Dxf2DViewer> {
        const instance = new Dxf2DViewer(container, options.extraMeta ?? []);
        await instance.load(options);
        return instance;
    }

    private async load({ url, onStatus }: DxfOpenOptions): Promise<void> {
        const started = performance.now();
        const loadParams = {
            url,
            fonts: DXF_FONTS,
            progressCbk: (phase: string, processed: number, total: number) => {
                const percent = total > 0 ? Math.round((processed / total) * 100) : undefined;
                if (phase === 'fetch') onStatus('Чтение файла…', percent);
                else if (phase === 'parse') onStatus('Разбор DXF…');
                else if (phase === 'prepare') onStatus('Подготовка геометрии…');
                else onStatus('Загрузка шрифтов…');
            },
        };

        // Пытаемся парсить в Web Worker'е; если он недоступен — на главном потоке.
        try {
            if (typeof Worker === 'undefined') throw new Error('no worker');
            await this.viewer.Load({
                ...loadParams,
                workerFactory: () => new Worker(new URL('./dxfWorker.ts', import.meta.url), { type: 'module' }),
            });
        } catch (workerError) {
            console.warn('dxf-viewer: worker недоступен, грузим в основном потоке', workerError);
            await this.viewer.Load(loadParams);
        }

        this.loadMs = performance.now() - started;
        this.dxf = this.viewer.GetDxf?.() ?? null;

        for (const layer of this.viewer.GetLayers()) {
            this.layersVisible.set(layer.name, layer.visible);
        }

        onStatus('Отрисовка…');
        this.ruler = new Ruler2D(this.host(), () => this.rulerChanged());
        requestAnimationFrame(() => {
            this.resize();
            this.fit();
        });
    }

    /* ------------------------------------------------------------ слои */
    layers(): LayerItem[] {
        const result: LayerItem[] = [];
        for (const layer of this.viewer.GetLayers(true)) {
            result.push({
                name: layer.name,
                label: layer.displayName || layer.name,
                color: `#${(layer.color & 0xffffff).toString(16).padStart(6, '0')}`,
                visible: this.layersVisible.get(layer.name) ?? layer.visible,
            });
        }
        return result.sort((a, b) => a.label.localeCompare(b.label, 'ru'));
    }

    setLayerVisible(name: string, visible: boolean): void {
        this.viewer.ShowLayer(name, visible);
        this.layersVisible.set(name, visible);
        this.layerVersion++;
    }

    onUpdate(callback: () => void): void {
        this.updateCallback = callback;
    }

    /* ------------------------------------------------------------ линейка */
    private host() {
        return {
            container: this.container,
            toWorld: (x: number, y: number) => {
                const s = this.viewer.CanvasToSceneCoord(x, y);
                const o = this.viewer.GetOrigin();
                return { x: s.x + o.x, y: s.y + o.y };
            },
            toPx: (x: number, y: number) => {
                const o = this.viewer.GetOrigin();
                return this.viewer.SceneToCanvasCoord(x - o.x, y - o.y);
            },
            pxPerUnit: () => {
                const a = this.viewer.SceneToCanvasCoord(0, 0);
                const b = this.viewer.SceneToCanvasCoord(1, 0);
                return Math.hypot(b.x - a.x, b.y - a.y);
            },
            index: () => this.buildIndex(),
            unitShort: () => {
                const u = this.unitsFactor().short;
                return u === '—' ? '' : u;
            },
            viewSignature: () => {
                const cam = this.viewer.GetCamera();
                return [cam.left, cam.right, cam.top, cam.bottom, cam.position.x, cam.position.y, this.layerVersion, this.container.clientWidth, this.container.clientHeight].join(',');
            },
        };
    }

    private buildIndex(): SnapIndex {
        if (!this.snapIndex || this.snapIndexVersion !== this.layerVersion) {
            this.snapIndex = SnapIndex.build(this.dxf, (name) => this.layersVisible.get(name) ?? true);
            this.snapIndexVersion = this.layerVersion;
        }
        return this.snapIndex;
    }

    private rulerChanged(): void {
        this.updateCallback?.();
    }

    /* ---------------------------------------------------------- свойства */
    private header(): Record<string, unknown> {
        return (this.dxf?.header ?? {}) as Record<string, unknown>;
    }

    private unitsFactor(): { short: string; toMm: number } {
        const code = Number(this.header()['$INSUNITS'] ?? 0);
        const unit = INSUNITS[code];
        return unit ? { short: unit.short, toMm: unit.toMm } : { short: '—', toMm: 1 };
    }

    panels(): PanelSection[] {
        const header = this.header();
        const acadver = typeof header['$ACADVER'] === 'string' ? (header['$ACADVER'] as string) : null;
        const units = this.unitsFactor();
        const bounds = this.viewer.GetBounds();

        const drawing: MetaItem[] = [...this.extraMeta];
        if (acadver) drawing.push({ label: 'Версия DXF', value: acadver, mono: true });
        drawing.push({
            label: 'Единицы',
            value: units.short === '—' ? 'не заданы' : units.short,
        });
        if (bounds) {
            const w = (bounds.maxX - bounds.minX) * units.toMm;
            const h = (bounds.maxY - bounds.minY) * units.toMm;
            drawing.push({ label: 'Габарит по X', value: formatLength(w) });
            drawing.push({ label: 'Габарит по Y', value: formatLength(h) });
        }
        drawing.push({ label: 'Слоёв', value: formatNumber([...this.viewer.GetLayers()].length) });
        if (this.dxf?.entities?.length) {
            drawing.push({ label: 'Объектов', value: formatNumber(this.dxf.entities.length) });
        }
        if (this.dxf?.blocks) {
            const blocks = Object.keys(this.dxf.blocks).filter((b) => b !== '*Model_Space' && b !== '*Paper_Space');
            if (blocks.length) drawing.push({ label: 'Блоков', value: formatNumber(blocks.length) });
        }
        if (this.loadMs) {
            drawing.push({ label: 'Обработка', value: `${Math.round(this.loadMs)} мс` });
        }

        const sections: PanelSection[] = [{ title: 'Чертёж', items: drawing }];

        const issues: MetaItem[] = [];
        if (acadver && acadver < 'AC1018') {
            issues.push({ label: 'Кодировка', value: 'старая (до R2004)' });
        }
        if (issues.length) {
            sections.push({
                title: 'Замечания',
                items: issues,
                note: 'Файлы старше DXF R2004 могут содержать текст в кодовой странице ANSI: часть надписей может отображаться некорректно. Пересохраните чертёж в DXF 2013+.',
            });
        }
        return sections;
    }

    /* ----------------------------------------------------------- кнопки */
    toolbar(): ToolButton[] {
        return [
            {
                id: 'fit', label: 'Вписать', icon: 'fit', group: 'view', title: 'Вписать чертёж в окно (F)',
                onClick: () => this.fit(),
            },
            {
                id: 'checkerboard', label: 'Белый фон', icon: 'contrast', group: 'view', active: this.checkerboard,
                title: 'Переключить светлую/тёмную тему чертежа',
                onClick: () => {
                    this.checkerboard = !this.checkerboard;
                    this.container.classList.toggle('light', this.checkerboard);
                },
            },
            {
                id: 'ruler', label: 'Линейка', icon: 'ruler', group: 'measure',
                active: this.ruler?.active ?? false,
                title: 'Линейка (M): клики ставят точки, показываются длина, ΔX, ΔY и угол',
                onClick: () => this.ruler?.toggleActive(),
            },
            {
                id: 'snap', label: 'Привязки', icon: 'snap', group: 'measure',
                active: this.ruler?.panelOpen ?? false,
                title: 'Настройки привязок: конечная точка, середина, центр, пересечение и др. (F3 — вкл/выкл)',
                onClick: () => this.ruler?.togglePanel(),
            },
            {
                id: 'ruler-clear', label: 'Очистить', icon: 'reset', group: 'measure',
                title: 'Удалить все измерения линейкой',
                onClick: () => this.ruler?.clear(),
            },
            {
                id: 'shot', label: 'Снимок', icon: 'camera', group: 'export', title: 'Сохранить текущий вид в PNG',
                onClick: async () => {
                    const blob = await this.screenshot();
                    if (!blob) return;
                    downloadBlob(blob, 'чертёж.png');
                },
            },
        ];
    }

    /* --------------------------------------------------------- геометрия */
    fit(): void {
        const bounds = this.viewer.GetBounds();
        if (!bounds) return;
        // библиотека сдвигает сцену на origin: границы нужно сдвинуть так же
        const o = this.viewer.GetOrigin();
        this.viewer.FitView(bounds.minX - o.x, bounds.maxX - o.x, bounds.minY - o.y, bounds.maxY - o.y, 0.06);
    }

    resize(): void {
        const rect = this.container.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
            this.viewer.SetSize(Math.floor(rect.width), Math.floor(rect.height));
        }
    }

    onCoords(callback: (coords: { x: number; y: number } | null) => void): void {
        this.coordCallback = callback;
    }

    statusText(): string {
        const units = this.unitsFactor();
        const base = `единицы: ${units.short === '—' ? 'не заданы' : units.short}`;
        const rule = this.ruler?.statusText() ?? '';
        return rule ? `${base} · ${rule}` : base;
    }

    async screenshot(): Promise<Blob | null> {
        const canvas = this.viewer.GetCanvas();
        if (!canvas) return null;
        this.viewer.Render();
        // снимок включает измерения линейкой (они рисуются поверх WebGL-канваса)
        const out = document.createElement('canvas');
        out.width = canvas.width;
        out.height = canvas.height;
        const ctx = out.getContext('2d');
        if (!ctx) return new Promise((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
        ctx.drawImage(canvas, 0, 0);
        const overlay = this.ruler?.overlayCanvas();
        if (overlay && overlay.width) ctx.drawImage(overlay, 0, 0, out.width, out.height);
        return new Promise((resolve) => out.toBlob((blob) => resolve(blob), 'image/png'));
    }

    destroy(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.coordCallback = null;
        this.ruler?.destroy();
        this.ruler = null;
        this.container.classList.remove('light');
        // Ссылку на рендерер берём до Destroy(); затем принудительно освобождаем
        // WebGL-контекст, иначе при частом переключении файлов браузер упирается
        // в лимит активных контекстов («renderer not available»).
        const renderer = this.viewer.GetRenderer?.() ?? null;
        try {
            this.viewer.Clear();
            this.viewer.Destroy();
        } catch (error) {
            console.warn('dxf-viewer: ошибка при освобождении', error);
        }
        try {
            (renderer as unknown as { dispose?: () => void; forceContextLoss?: () => void })?.dispose?.();
            (renderer as unknown as { forceContextLoss?: () => void })?.forceContextLoss?.();
        } catch {
            /* контекст уже потерян */
        }
        this.container.innerHTML = '';
    }
}
