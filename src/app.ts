/**
 * Приложение: список файлов, маршрутизация по типам, панель инструментов,
 * свойства, обработка drag&drop, горячие клавиши.
 */
import './styles.css';
import { FILE_ACCEPT, FORMATS, formatOf, extOf, sniffFormat, type FormatSpec } from './formats';
import { formatBytes, formatNumber, readHead } from './lib/utils';
import { dwgToDxf } from './lib/wasm';
import { parseM3D, loadAssembly, parseAssembly } from './lib/kompas/m3d';
import { initCloud } from './lib/cloud';
import { partsToStl } from './converters/kompasToStl';
import { isKompasDft, kompasDftToDxf } from './converters/kompasDft';
import { kompasCdwToDxf } from './converters/kompasCdw';
import { hpglToDxf } from './converters/hpgl';
import { dxbToDxf } from './converters/dxb';
import { dwfxToSvg } from './converters/dwfx';
import { extractOleThumbnail } from './converters/oleThumb';
import { extractEmbeddedImages, pickLargestDecodable } from './converters/preview';
import { OpenError } from './lib/openError';
import { convertAssemblyParts, convertInventorLocally, fileKey, readAssemblyPlan } from './lib/ipt2step';
import { Dxf2DViewer } from './viewers/dxf';
import { Model3DViewer } from './viewers/model3d';
import { PdfViewer } from './viewers/pdf';
import { ImageViewer } from './viewers/image';
import { tiffToPng } from './converters/tiff';
import { icon } from './ui/icons';
import type { MetaItem, ToolButton, ViewerHandle } from './viewers/types';

const ASSET = import.meta.env.BASE_URL;

interface ExportTip {
    title: string;
    steps: string[];
    note: string;
}

/** Инструкция, как получить PDF или DWG из программы, в которой сделан файл. */
const EXPORT_TIPS: Record<string, ExportTip> = {
    idw: {
        title: 'Чертёж Inventor: надписи и размеры на сайте не читаются',
        steps: [
            'В Autodesk Inventor откройте этот чертёж (.idw).',
            'Выберите «Файл» → «Экспорт» → «PDF» (или «DWG»).',
            'Загрузите полученный файл сюда — надписи, размеры и линейка откроются полностью.',
        ],
        note: 'Здесь показано только встроенное превью листа.',
    },
    cdw: {
        title: 'Чертёж КОМПАС-3D: надписи и размеры на сайте не читаются',
        steps: [
            'В КОМПАС-3D откройте этот чертёж (.cdw).',
            'Выберите «Файл» → «Сохранить как…» и формат PDF (или DWG).',
            'Загрузите полученный файл сюда.',
        ],
        note: 'Названия пунктов меню могут немного отличаться в вашей версии КОМПАСа.',
    },
    m3d: {
        title: 'Модель КОМПАС-3D не читается',
        steps: [
            'В КОМПАС-3D откройте модель (.m3d).',
            'Выберите «Файл» → «Сохранить как…» и формат STEP (или STL).',
            'Загрузите полученный файл сюда — он откроется в 3D.',
        ],
        note: 'Названия пунктов меню могут немного отличаться в вашей версии КОМПАСа.',
    },
    a3d: {
        title: 'Сборка КОМПАС-3D не читается',
        steps: [
            'В КОМПАС-3D откройте сборку (.a3d).',
            'Выберите «Файл» → «Сохранить как…» и формат STEP (или STL).',
            'Загрузите полученный файл сюда — он откроется в 3D.',
        ],
        note: 'Названия пунктов меню могут немного отличаться в вашей версии КОМПАСа.',
    },
};
/** В обычной сборке примеры лежат в samples/, в «плоской» — рядом с index.html. */
const SAMPLES_BASE = import.meta.env.VITE_SAMPLES_BASE ?? 'samples/';

const SAMPLES = [
    { file: 'detail-plate.dxf', title: 'Деталь: опорная плита', desc: 'DXF · слои, блоки, штриховка, текст' },
    { file: 'plan.dxf', title: 'План этажа', desc: 'DXF · архитектурный план, М 1:100' },
    { file: 'bracket.stl', title: 'Кронштейн (STL)', desc: '3D-сетка · 1 072 треугольника' },
    { file: 'bracket.glb', title: 'Кронштейн (glTF)', desc: '3D · бинарный glTF' },
    { file: 'step-assembly.stp', title: 'Сборка STEP', desc: 'B-Rep · OpenCascade' },
    { file: 'detail-plate.pdf', title: 'Чертёж в PDF', desc: 'PDF · просмотр через pdf.js' },
    { file: 'detail-plate.png', title: 'Скан чертежа (PNG)', desc: 'Изображение · зум и панорама' },
    { file: 'dwg-sample.dwg', title: 'DWG-чертёж', desc: 'DWG · конвертация LibreDWG → DXF' },
];

const DWG_VERSIONS: Record<string, string> = {
    AC1006: 'R10', AC1009: 'R11/R12', AC1012: 'R13', AC1014: 'R14', AC1015: 'AutoCAD 2000',
    AC1018: 'AutoCAD 2004', AC1021: 'AutoCAD 2007', AC1024: 'AutoCAD 2010', AC1027: 'AutoCAD 2013',
    AC1032: 'AutoCAD 2018',
};

interface FileEntry {
    id: string;
    file: File;
    name: string;
    size: number;
    ext: string;
    spec: FormatSpec;
}

function newId(): string {
    return typeof crypto !== 'undefined' && 'randomUUID' in crypto
        ? crypto.randomUUID()
        : `f${Date.now()}${Math.round(Math.random() * 1e6)}`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function qs<T extends HTMLElement>(selector: string): T {
    const node = document.querySelector<T>(selector);
    if (!node) throw new Error(`Не найден элемент ${selector}`);
    return node;
}

/** Смещение TIFF-заголовка (II*\\0 или MM\\0*) в первых 1 МБ файла, либо -1. */
function findTiffOffset(buffer: ArrayBuffer): number {
    const u8 = new Uint8Array(buffer, 0, Math.min(buffer.byteLength, 1 << 20));
    for (let i = 0; i + 4 <= u8.length; i++) {
        if ((u8[i] === 0x49 && u8[i + 1] === 0x49 && u8[i + 2] === 0x2a && u8[i + 3] === 0x00) ||
            (u8[i] === 0x4d && u8[i + 1] === 0x4d && u8[i + 2] === 0x00 && u8[i + 3] === 0x2a)) {
            return i;
        }
    }
    return -1;
}

export class App {
    private files: FileEntry[] = [];
    private activeId: string | null = null;
    private viewer: ViewerHandle | null = null;
    private openToken = 0;
    private coords: { x: number; y: number } | null = null;
    private coordPending = false;
    private objectUrls = new Set<string>();
    private dragDepth = 0;

    private viewport = qs('#viewport');
    private viewerMount = el('div', 'viewer-mount');
    private canvasHost = el('div', 'canvas-host');
    private overlay = qs('#overlay');
    private overlayTitle = qs('#overlay-title');
    private overlaySub = qs('#overlay-sub');
    private progress = qs('#progress');
    private progressBar = qs('#progress-bar');
    private emptyState = qs('#empty-state');
    private fileList = qs('#file-list');
    private fileCount = qs('#file-count');
    private toolbar = qs('#toolbar');
    private inspector = qs('#inspector');
    private inspectorBody = qs('#inspector-body');
    private statusbar = qs('#statusbar');
    private modal = qs<HTMLDialogElement>('#modal');
    private modalTitle = qs('#modal-title');
    private modalBody = qs('#modal-body');
    private dropHint = qs('#drop-hint');
    private fileInput = qs<HTMLInputElement>('#file-input');

    constructor() {
        this.viewerMount.appendChild(this.canvasHost);
        this.viewport.insertBefore(this.viewerMount, this.overlay);
        // строка состояния обновляется после каждого клика в области просмотра (линейка)
        this.viewport.addEventListener('pointerup', () => setTimeout(() => this.renderStatus(), 0));
        this.fileInput.accept = FILE_ACCEPT;
        this.wireEvents();
        initCloud((files) => void this.addFiles(files));
        this.renderFileList();
        this.renderStatus();
        this.renderFormatChips();
        this.renderInspector();
    }

    /* ------------------------------------------------------------- события */
    private wireEvents(): void {
        qs('#btn-open').addEventListener('click', () => this.fileInput.click());
        qs('#btn-open-empty').addEventListener('click', () => this.fileInput.click());
        qs('#sidebar-drop').addEventListener('click', () => this.fileInput.click());
        this.fileInput.addEventListener('change', () => {
            const files = Array.from(this.fileInput.files ?? []);
            this.fileInput.value = '';
            if (files.length) void this.addFiles(files);
        });

        qs('#btn-samples').addEventListener('click', () => this.openSamplesDialog());
        qs('#btn-samples-empty').addEventListener('click', () => this.openSamplesDialog());
        qs('#btn-formats').addEventListener('click', () => this.openFormatsDialog());
        qs('#btn-url').addEventListener('click', () => this.openUrlDialog());
        qs('#btn-inspector-close').addEventListener('click', () => this.inspector.classList.add('hidden'));
        qs('#btn-inspector').addEventListener('click', () => {
            this.inspector.classList.toggle('hidden');
            if (!this.inspector.classList.contains('hidden')) this.renderInspector();
        });
        qs('#modal-close').addEventListener('click', () => this.modal.close());
        this.modal.addEventListener('click', (event) => {
            if (event.target === this.modal) this.modal.close();
        });

        // drag & drop по всему окну
        window.addEventListener('dragenter', (event) => {
            if (!this.hasFiles(event)) return;
            event.preventDefault();
            this.dragDepth++;
            this.dropHint.hidden = false;
        });
        window.addEventListener('dragover', (event) => {
            if (!this.hasFiles(event)) return;
            event.preventDefault();
            if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
        });
        window.addEventListener('dragleave', (event) => {
            if (!this.hasFiles(event)) return;
            this.dragDepth = Math.max(0, this.dragDepth - 1);
            if (this.dragDepth === 0) this.dropHint.hidden = true;
        });
        window.addEventListener('drop', (event) => {
            event.preventDefault();
            this.dragDepth = 0;
            this.dropHint.hidden = true;
            const files = Array.from(event.dataTransfer?.files ?? []);
            if (files.length) void this.addFiles(files);
            else if (event.dataTransfer?.items?.length) {
                this.showError('Папки не поддерживаются', 'Перетащите отдельные файлы (или выберите их через диалог).');
            }
        });

        window.addEventListener('keydown', (event) => this.onKeyDown(event));
        window.addEventListener('resize', () => this.viewer?.resize());
    }

    private hasFiles(event: DragEvent): boolean {
        return Array.from(event.dataTransfer?.types ?? []).includes('Files');
    }

    private onKeyDown(event: KeyboardEvent): void {
        if (event.target instanceof HTMLInputElement) return;
        const key = event.key.toLowerCase();
        if (key === 'escape') {
            if (this.modal.open) this.modal.close();
            return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) {
            if (key === 'o') {
                event.preventDefault();
                this.fileInput.click();
            }
            return;
        }
        if (key === 'f') this.viewer?.fit();
        if (key === 'w') this.triggerTool('wireframe');
        if (key === 'e') this.triggerTool('edges');
        if (key === 'g') this.triggerTool('grid');
        if (key === '=' || key === '+') this.triggerTool('zoom-in');
        if (key === '-' || key === '_') this.triggerTool('zoom-out');
    }

    private triggerTool(id: string): void {
        const button = this.viewer?.toolbar().find((item) => item.id === id);
        if (!button) return;
        void Promise.resolve(button.onClick()).then(() => {
            this.renderToolbar();
            this.renderInspector();
            this.renderStatus();
        });
    }

    /* -------------------------------------------------------------- файлы */
    /** Кнопка «Скачать EMF (неполный)» для .cdw: частичный конвертер (см. converters/cdwToEmf.ts). */
    private async addPartialEmfButton(host: HTMLElement, buffer: ArrayBuffer, fileName: string): Promise<void> {
        try {
            const { kompasCdwToEmf } = await import('./converters/cdwToEmf');
            const result = kompasCdwToEmf(buffer);
            const link = document.createElement('a');
            link.href = this.objectUrl(result.emf);
            link.download = fileName.replace(/\.[^.]+$/, '') + ' (частичный).emf';
            link.textContent = 'Скачать частичный EMF';
            link.title = 'Частичный экспорт: штриховка и часть размеров в .cdw без EMF пока не распознаются';
            link.style.cssText = 'display:inline-block;margin-top:8px;background:#1e293b;border:1px solid #475569;color:#e2e8f0;padding:6px 12px;border-radius:6px;font-size:13px;text-decoration:none;';
            host.style.position ||= 'relative';
            const banner = document.createElement('div');
            banner.setAttribute('role', 'note');
            banner.className = 'cdw-note-banner';
            banner.style.cssText = 'position:absolute;top:12px;left:50%;transform:translateX(-50%);z-index:30;max-width:92%;width:640px;background:rgba(15,23,42,0.95);border:1px solid #f59e0b;color:#e2e8f0;padding:12px 16px;border-radius:8px;font-size:13px;line-height:1.5;box-shadow:0 4px 16px rgba(0,0,0,0.4);';
            banner.innerHTML = '';
            const title = document.createElement('div');
            title.style.cssText = 'font-weight:600;margin-bottom:6px;color:#fcd34d;';
            title.textContent = 'Приносим извинения: чертёж может отображаться неполно';
            const body = document.createElement('div');
            body.textContent = 'Чертёж .cdw без экспорта в EMF читается частично: штриховка, часть размеров и окружности могут не показываться или стоять не на месте. Чтобы получить точный вид:';
            const steps = document.createElement('ol');
            steps.style.cssText = 'margin:6px 0 0 18px;padding:0;';
            const items = [
                'Откройте этот чертёж в КОМПАС-3D.',
                'Выберите Файл → Сохранить как → Enhanced Metafile (*.emf).',
                'Назовите файл так же, как .cdw, и сохраните рядом.',
                'На сайте загрузите .cdw и .emf вместе, выбрав оба файла. Лист откроется полностью, с размерами, штриховкой и надписями.',
            ];
            for (const t of items) { const li = document.createElement('li'); li.textContent = t; steps.appendChild(li); }
            banner.append(title, body, steps, link);
            host.appendChild(banner);
        } catch (err) {
            console.warn('Частичный EMF недоступен', err);
        }
    }

    private async addFiles(list: File[]): Promise<void> {
        const added: FileEntry[] = [];
        for (const file of list) {
            const head = await readHead(file, 2048);
            const declared = extOf(file.name);
            const declaredSpec = formatOf(declared);
            const sniffed = sniffFormat(head, file.name);
            let ext = declared || sniffed || '';
            if (sniffed && sniffed !== declared) {
                const sniffedSpec = formatOf(sniffed);
                // расширение неизвестно/не поддерживается — верим содержимому
                if (declaredSpec.status === 'no' && sniffedSpec.status !== 'no') ext = sniffed;
                // «.dxf», внутри которого на самом деле DWG — частая ошибка переименования
                if (declared === 'dxf' && sniffed === 'dwg') ext = 'dwg';
            }
            const duplicate = this.files.some((entry) => entry.name === file.name && entry.size === file.size);
            if (duplicate) continue;
            added.push({
                id: newId(),
                file,
                name: file.name,
                size: file.size,
                ext,
                spec: formatOf(ext),
            });
        }
        if (!added.length) {
            this.renderFileList();
            return;
        }
        this.files.push(...added);
        this.renderFileList();
        await this.open(added[0]);
    }

    private renderFileList(): void {
        this.fileList.textContent = '';
        this.fileCount.textContent = String(this.files.length);

        for (const entry of this.files) {
            const item = el('li', `file-item${entry.id === this.activeId ? ' active' : ''}`);
            const badge = el('div', `file-badge kind-${entry.spec.kind}`, (entry.ext || '?').slice(0, 4));
            badge.title = entry.spec.label;

            const text = el('div', 'file-text');
            text.appendChild(el('div', 'file-name', entry.name));
            const meta = el('div', 'file-meta');
            const statusLabel = entry.spec.status === 'ok' ? '' : entry.spec.status === 'warn' ? ' · открывается в браузере' : ' · не поддерживается';
            meta.textContent = `${formatBytes(entry.size)}${statusLabel}`;
            text.appendChild(meta);

            const remove = el('button', 'icon-btn file-remove', '×');
            remove.type = 'button';
            remove.title = 'Убрать из списка';
            remove.addEventListener('click', (event) => {
                event.stopPropagation();
                this.removeFile(entry.id);
            });

            item.append(badge, text, remove);
            item.addEventListener('click', () => void this.open(entry));
            this.fileList.appendChild(item);
        }
    }

    private removeFile(id: string): void {
        const index = this.files.findIndex((entry) => entry.id === id);
        if (index < 0) return;
        const wasActive = this.activeId === id;
        this.files.splice(index, 1);
        if (wasActive) {
            this.activeId = null;
            this.teardownViewer();
            this.emptyState.hidden = this.files.length > 0;
            this.toolbar.hidden = true;
            this.renderInspector();
            this.renderToolbar();
        }
        this.renderFileList();
        this.renderStatus();
        if (wasActive && this.files.length) void this.open(this.files[Math.min(index, this.files.length - 1)]);
    }

    /* -------------------------------------------------------- открытие файла */
    private async open(entry: FileEntry): Promise<void> {
        const token = ++this.openToken;
        this.activeId = entry.id;
        this.renderFileList();
        this.teardownViewer();
        this.coords = null;
        this.emptyState.hidden = true;
        this.setOverlay('loading', 'Открытие файла', entry.name);

        const onStatus = (text: string, progress?: number) => {
            if (token !== this.openToken) return;
            this.setOverlay('loading', this.overlayTitle.textContent ?? 'Загрузка', text, progress);
        };

        try {
            const viewer = await this.createViewer(entry, token, onStatus);
            if (token !== this.openToken) {
                viewer.destroy();
                return;
            }
            this.viewer = viewer;
            this.hideOverlay();
            this.toolbar.hidden = false;
            this.renderToolbar();
            this.renderInspector();
            this.renderStatus();
            // панель инструментов изменила высоту сцены — пересчитываем и вписываем
            requestAnimationFrame(() => {
                this.viewer?.resize();
                this.viewer?.fit();
            });
            viewer.onUpdate?.(() => {
                this.renderToolbar();
                this.renderInspector();
                this.renderStatus();
            });
            viewer.onCoords?.((coords) => {
                this.coords = coords;
                if (this.coordPending) return;
                this.coordPending = true;
                requestAnimationFrame(() => {
                    this.coordPending = false;
                    this.renderStatus();
                });
            });
        } catch (error) {
            if (token !== this.openToken) return;
            if (error instanceof OpenError) console.warn(error.message);
            else console.error(error);
            const title = error instanceof OpenError ? error.message : 'Не удалось открыть файл';
            const hint =
                error instanceof OpenError
                    ? error.hint ?? 'Откройте раздел «Форматы», чтобы увидеть поддерживаемые расширения.'
                    : (error as Error)?.message ?? 'Неизвестная ошибка';
            this.showError(title, hint);
            this.renderFileList();
        }
    }

    private async createViewer(
        entry: FileEntry,
        token: number,
        onStatus: (text: string, progress?: number) => void,
    ): Promise<ViewerHandle> {
        const host = this.canvasHost;

        switch (entry.spec.kind) {
            case 'dxf': {
                const url = this.objectUrl(entry.file);
                return Dxf2DViewer.open(host, { url, onStatus });
            }
            case 'dwg': {
                const buffer = await entry.file.arrayBuffer();
                const version = this.dwgVersion(buffer);
                const dxfBytes = await dwgToDxf(buffer, (text) => {
                    if (token === this.openToken) onStatus(text);
                });
                const blob = new Blob([dxfBytes as BlobPart], { type: 'text/plain;charset=utf-8' });
                const url = this.objectUrl(blob);
                const extraMeta: MetaItem[] = [];
                if (version) extraMeta.push({ label: 'Версия DWG', value: version, mono: true });
                extraMeta.push({ label: 'Конвертация', value: 'LibreDWG → DXF' });
                return Dxf2DViewer.open(host, {
                    url,
                    onStatus,
                    extraMeta,
                });
            }
            case 'hpgl': {
                const text = await entry.file.text();
                const result = hpglToDxf(text);
                const url = this.objectUrl(new Blob([result.dxf], { type: 'text/plain;charset=utf-8' }));
                return Dxf2DViewer.open(host, {
                    url,
                    onStatus,
                    extraMeta: [
                        { label: 'Конвертация', value: 'HPGL → DXF' },
                        { label: 'Полилинии', value: String(result.polylines), mono: true },
                        { label: 'Тексты', value: String(result.texts), mono: true },
                    ],
                });
            }
            case 'dgn': {
                onStatus('Чтение MicroStation DGN…');
                const { dgnToDxf } = await import('./converters/dgn');
                const result = await dgnToDxf(new Uint8Array(await entry.file.arrayBuffer()), entry.name);
                const url = this.objectUrl(new Blob([result.dxf], { type: 'text/plain;charset=utf-8' }));
                const skippedTotal = Object.values(result.skipped).reduce((a, b) => a + b, 0);
                const extraMeta: MetaItem[] = [
                    { label: 'Конвертация', value: 'DGN → DXF' },
                    { label: 'Версия DGN', value: result.version, mono: true },
                    { label: 'Объектов', value: String(result.entities), mono: true },
                    { label: 'Слоёв', value: String(result.layers), mono: true },
                ];
                if (result.contoursOnly) extraMeta.push({ label: 'Штриховок (контуры)', value: String(result.contoursOnly), mono: true });
                if (skippedTotal) extraMeta.push({ label: 'Не показано', value: String(skippedTotal), mono: true });
                return Dxf2DViewer.open(host, { url, onStatus, extraMeta });
            }
            case 'dxb': {
                const result = dxbToDxf(await entry.file.arrayBuffer());
                const url = this.objectUrl(new Blob([result.dxf], { type: 'text/plain;charset=utf-8' }));
                return Dxf2DViewer.open(host, {
                    url,
                    onStatus,
                    extraMeta: [
                        { label: 'Конвертация', value: 'DXB → DXF' },
                        { label: 'Объектов', value: String(result.entities), mono: true },
                    ],
                });
            }
            case 'emf': {
                onStatus('Чтение EMF…');
                const { emfToSvg } = await import('./converters/emf');
                const result = emfToSvg(await entry.file.arrayBuffer());
                const blob = new Blob([result.svg], { type: 'image/svg+xml' });
                return new ImageViewer(host, this.objectUrl(blob), entry.name, blob.size);
            }
            case 'tiff': {
                const { openTiffLayers } = await import('./viewers/tiff-layers');
                return openTiffLayers(
                    host,
                    await entry.file.arrayBuffer(),
                    entry.name,
                    entry.file.size,
                    (blob) => this.objectUrl(blob),
                    onStatus,
                );
            }
            case 'psd': {
                const { openPsd } = await import('./viewers/psd');
                return openPsd(
                    host,
                    await entry.file.arrayBuffer(),
                    entry.name,
                    entry.file.size,
                    (blob) => this.objectUrl(blob),
                    onStatus,
                );
            }
            case 'ole': {
                if (entry.ext === 'dft') {
                    const dftBuffer = await entry.file.arrayBuffer();
                    if (isKompasDft(dftBuffer)) {
                        onStatus('Разбор чертежа КОМПАС…');
                        const dxfBlob = kompasDftToDxf(dftBuffer);
                        return Dxf2DViewer.open(host, { url: this.objectUrl(dxfBlob), onStatus });
                    }
                }
                onStatus('Поиск встроенного превью…');
                const buffer = await entry.file.arrayBuffer();
                if (entry.ext === 'cdw') {
                    // Если рядом (в тех же файлах) есть экспорт листа в EMF с тем же именем — это точный эталон КОМПАС
                    const stemOf = (name: string) => fileKey(name).replace(/\.[^.]+$/, '');
                    const sibling = this.files.find((f) => f.ext === 'emf' && stemOf(f.name) === stemOf(entry.name));
                    if (sibling) {
                        try {
                            onStatus('Чтение экспорта EMF листа…');
                            const { emfToSvg } = await import('./converters/emf');
                            const result = emfToSvg(await sibling.file.arrayBuffer());
                            const blob = new Blob([result.svg], { type: 'image/svg+xml' });
                            return new ImageViewer(host, this.objectUrl(blob), entry.name, blob.size);
                        } catch (err) {
                            console.warn('EMF рядом с .cdw не открылся, пробую разбор .cdw', err);
                        }
                    }
                    // геометрия: читатель КОМПАС (старый контейнер KF) → DXF с линейкой и вписыванием
                    try {
                        onStatus('Разбор чертежа КОМПАС…');
                        const cdw = kompasCdwToDxf(buffer);
                        if (cdw.count > 0) {
                            const cdwViewer = await Dxf2DViewer.open(host, { url: this.objectUrl(cdw.blob), onStatus });
                            await this.addPartialEmfButton(host, buffer, entry.name);
                            return cdwViewer;
                        }
                    } catch (err) {
                        console.warn('Разбор .cdw не удался, показываю превью листа', err);
                    }
                    // запасной вариант: превью листа (TIFF внутри файла, обычно со смещения 84)
                    const tiffAt = findTiffOffset(buffer);
                    if (tiffAt >= 0) {
                        const sheet = await tiffToPng(buffer.slice(tiffAt));
                        return new ImageViewer(
                            host,
                            this.objectUrl(sheet.blob),
                            entry.name,
                            sheet.blob.size,
                            'превью листа из файла КОМПАС (низкое разрешение). Геометрия не читается: для размеров сохраните из КОМПАС в DXF.',
                        );
                    }
                }
                // 1) стандартная миниатюра в свойствах файла; 2) запасной вариант — любая
                // встроенная PNG/JPEG/BMP, которую браузер способен декодировать
                if (EXPORT_TIPS[entry.ext]) this.showExportTip(EXPORT_TIPS[entry.ext]);
                const thumb = extractOleThumbnail(buffer);
                let previewUrl: string | null = thumb ? this.objectUrl(thumb.blob) : null;
                let previewSize = thumb?.blob.size ?? 0;
                if (!previewUrl) {
                    const found = await pickLargestDecodable(extractEmbeddedImages(buffer));
                    if (found) {
                        this.objectUrls.add(found.url);
                        previewUrl = found.url;
                        previewSize = found.image.bytes;
                    }
                }
                if (!previewUrl) {
                    throw new OpenError(
                        `В файле .${entry.ext} нет встроенного превью`,
                        entry.ext === 'ipt' || entry.ext === 'iam'
                            ? `Формат .${entry.ext} — закрытый CAD-формат Autodesk Inventor.\n\n` +
                              `Чтобы открыть деталь в 3D легко и без регистрации:\n` +
                              `1. В Autodesk Inventor: «Файл» → «Экспорт» → «CAD» → выберите STEP (.step) или STL (.stl);\n` +
                              `2. Перетащите полученный .step файл сюда — он откроется мгновенно в 3D без регистрации.`
                            : (entry.spec.hint ?? 'Сохраните файл в STEP, DXF или PDF.'),
                    );
                }
                return new ImageViewer(
                    host,
                    previewUrl,
                    entry.name,
                    previewSize,
                    entry.ext === 'ipt' || entry.ext === 'iam'
                        ? 'Встроенное превью детали (без регистрации). Для 3D: в Inventor Файл → Экспорт → STEP'
                        : 'только превью, геометрия не читается',
                );
            }
            case 'inventor': {
                // Перевод .ipt/.iam выполняется в браузере, файл никуда не уходит
                if (entry.ext === 'iam') return this.openAssembly(entry, host, token, onStatus);
                const step = await convertInventorLocally(entry.file, onStatus);
                if (token !== this.openToken) throw new OpenError('Открытие отменено', '');
                return Model3DViewer.create(host, {
                    data: step.buffer.slice(step.byteOffset, step.byteOffset + step.byteLength) as ArrayBuffer,
                    ext: 'step',
                    fileName: entry.name.replace(/\.[^.]+$/, '.step'),
                    onStatus,
                });
            }
            case 'kompas': {
                onStatus('Чтение КОМПАС-3D…');
                const buffer = await entry.file.arrayBuffer();
                let parts;
                let missing: string[] = [];
                if (entry.ext === 'a3d') {
                    // детали сборки берём из уже загруженных файлов по имени
                    const resolve = async (name: string): Promise<ArrayBuffer | null> => {
                        const found = this.files.find((f) => fileKey(f.name) === fileKey(name));
                        return found ? found.file.arrayBuffer() : null;
                    };
                    const asm = await loadAssembly(buffer, resolve);
                    parts = asm.parts;
                    missing = asm.missing;
                } else {
                    parts = parseM3D(buffer).parts;
                }
                if (token !== this.openToken) throw new OpenError('Открытие отменено', '');
                if (!parts.length) {
                    throw new OpenError('В файле нет геометрии', `Не удалось найти тела в «${entry.name}».`);
                }
                const stl = partsToStl(parts);
                if (missing.length) onStatus(`Не загружены детали: ${missing.join(', ')}`);
                const viewer = await Model3DViewer.create(host, {
                    data: stl,
                    ext: 'stl',
                    fileName: entry.name.replace(/\.[^.]+$/, '.stl'),
                    onStatus,
                });
                if (entry.ext === 'a3d' && parseAssembly(buffer).legacy) {
                    const note = document.createElement('div');
                    note.setAttribute('role', 'note');
                    note.style.cssText =
                        'position:absolute;top:12px;left:50%;transform:translateX(-50%);background:rgba(120,53,15,0.95);border:1px solid #f59e0b;color:#fef3c7;padding:10px 16px;border-radius:8px;font-size:13px;z-index:20;max-width:92%;text-align:center;box-shadow:0 4px 16px rgba(0,0,0,0.4);';
                    note.textContent =
                        'Эта сборка КОМПАС записана в старом формате, и расположение деталей может отображаться неверно. Приносим извинения за неудобство. Для точной сборки откройте файл в КОМПАС-3D.';
                    host.style.position ||= 'relative';
                    host.appendChild(note);
                }
                return viewer;
            }
            case 'dwfx': {
                onStatus('Разбор DWFx…');
                const result = dwfxToSvg(await entry.file.arrayBuffer());
                return new ImageViewer(host, this.objectUrl(result.blob), entry.name, result.blob.size);
            }
            case 'model':
            case 'step': {
                const data = await entry.file.arrayBuffer();
                return Model3DViewer.create(host, {
                    data,
                    ext: entry.ext,
                    fileName: entry.name,
                    onStatus,
                });
            }
            case 'pdf': {
                const data = await entry.file.arrayBuffer();
                return PdfViewer.create(host, data, onStatus);
            }
            case 'image': {
                const url = this.objectUrl(entry.file);
                return new ImageViewer(host, url, entry.name, entry.size);
            }
            default:
                throw new OpenError(
                    `Формат .${entry.ext || '?'} не поддерживается`,
                    entry.spec.hint ??
                        'Сохраните файл в DXF, PDF, STEP или STL — эти форматы открываются в браузере.',
                );
        }
    }

    private dwgVersion(buffer: ArrayBuffer): string | null {
        const head = new TextDecoder('latin1').decode(new Uint8Array(buffer.slice(0, 6)));
        return DWG_VERSIONS[head] ?? null;
    }

    private objectUrl(blob: Blob): string {
        const url = URL.createObjectURL(blob);
        this.objectUrls.add(url);
        return url;
    }

    /** Сборка .iam: детали берутся из загруженных файлов по именам из сборки. */
    private async openAssembly(
        entry: FileEntry,
        host: HTMLElement,
        token: number,
        onStatus: (text: string, progress?: number) => void,
    ): Promise<ViewerHandle> {
        onStatus('Чтение состава сборки…', 1);
        const plan = await readAssemblyPlan(entry.file);
        if (token !== this.openToken) throw new OpenError('Открытие отменено', '');

        const needed = new Map<string, string>();
        for (const placement of plan.placements) needed.set(fileKey(placement.file), placement.file);
        const loaded = new Map(this.files.filter((f) => f.ext === 'ipt').map((f) => [fileKey(f.name), f]));
        const missing = [...needed.entries()].filter(([key]) => !loaded.has(key)).map(([, name]) => name);
        if (missing.length) {
            throw new OpenError(
                'В сборке не хватает деталей',
                `Загрузите эти файлы в список (перетащите в окно) и откройте сборку снова: ${missing.join(', ')}`,
            );
        }

        const partInputs: { name: string; bytes: Uint8Array }[] = [];
        for (const [key, name] of needed) {
            const file = loaded.get(key);
            if (!file) continue;
            partInputs.push({ name, bytes: new Uint8Array(await file.file.arrayBuffer()) });
        }
        const steps = await convertAssemblyParts(partInputs, onStatus);
        if (token !== this.openToken) throw new OpenError('Открытие отменено', '');

        const parts = plan.placements.map((placement) => {
            const step = steps.get(needed.get(fileKey(placement.file)) ?? placement.file);
            if (!step) throw new OpenError('Деталь не переведена', placement.file);
            return {
                name: placement.file.replace(/\.[^.]+$/, ''),
                data: step.buffer.slice(step.byteOffset, step.byteOffset + step.byteLength) as ArrayBuffer,
                matrix: placement.matrix,
            };
        });
        return Model3DViewer.create(host, {
            data: new ArrayBuffer(0),
            ext: 'assembly',
            fileName: entry.name,
            onStatus,
            parts,
        });
    }

    private teardownViewer(): void {
        this.viewer?.destroy();
        this.viewer = null;
        this.canvasHost.textContent = '';
        this.canvasHost.classList.remove('light');
        for (const url of this.objectUrls) URL.revokeObjectURL(url);
        this.objectUrls.clear();
    }

    /* ----------------------------------------------------------- оверлеи */
    private setOverlay(mode: 'loading' | 'error', title: string, sub: string, progress?: number): void {
        // кнопки от предыдущей ошибки не должны накапливаться
        this.overlay.querySelector('.overlay-actions')?.remove();
        this.overlay.hidden = false;
        this.overlay.classList.toggle('error', mode === 'error');
        this.overlayTitle.textContent = title;
        this.overlaySub.textContent = sub;
        const showProgress = typeof progress === 'number' && progress > 0 && progress < 100;
        this.progress.hidden = !showProgress;
        if (showProgress) this.progressBar.style.width = `${progress}%`;
    }

    private hideOverlay(): void {
        this.overlay.hidden = true;
        this.overlay.classList.remove('error');
        this.progress.hidden = true;
        this.progressBar.style.width = '0%';
    }

    /** Центральное окно с инструкцией: как получить из CAD-программы PDF или DWG. */
    private showExportTip(tip: ExportTip): void {
        document.querySelector('.export-tip')?.remove();
        const box = document.createElement('div');
        box.className = 'export-tip';
        box.style.cssText =
            'position:fixed;inset:0;z-index:50;display:flex;align-items:center;justify-content:center;background:rgba(5,8,14,.72)';
        const card = document.createElement('div');
        card.style.cssText =
            'max-width:460px;margin:16px;padding:22px 24px;border-radius:12px;background:#151d2b;color:#e6edf7;border:1px solid #2c3a52;font:14px/1.5 system-ui,sans-serif;box-shadow:0 12px 40px rgba(0,0,0,.5)';
        const title = document.createElement('div');
        title.textContent = tip.title;
        title.style.cssText = 'font-size:17px;font-weight:600;margin-bottom:10px';
        const list = document.createElement('ol');
        list.style.cssText = 'margin:0 0 12px 18px;padding:0';
        for (const step of tip.steps) {
            const li = document.createElement('li');
            li.textContent = step;
            li.style.marginBottom = '6px';
            list.appendChild(li);
        }
        const note = document.createElement('div');
        note.textContent = tip.note;
        note.style.cssText = 'color:#9fb0c8;font-size:12.5px;margin-bottom:16px';
        const ok = document.createElement('button');
        ok.textContent = 'Понятно';
        ok.style.cssText =
            'padding:8px 18px;border-radius:8px;border:0;background:#2f7cf6;color:#fff;font-size:14px;cursor:pointer';
        ok.addEventListener('click', () => box.remove());
        box.addEventListener('click', (event) => {
            if (event.target === box) box.remove();
        });
        card.append(title, list, note, ok);
        box.appendChild(card);
        document.body.appendChild(box);
    }

    private showError(title: string, hint: string): void {
        this.setOverlay('error', title, hint);
        const actions = el('div', 'overlay-actions');
        const close = el('button', 'btn btn-sm', 'Скрыть');
        close.type = 'button';
        close.addEventListener('click', () => this.hideOverlay());
        const formats = el('button', 'btn btn-sm', 'Какие форматы поддерживаются');
        formats.type = 'button';
        formats.addEventListener('click', () => this.openFormatsDialog());
        actions.append(close, formats);
        this.overlay.querySelector('.overlay-box')?.appendChild(actions);
        this.renderStatus();
    }

    /* ---------------------------------------------------- тулбар и свойства */
    private renderToolbar(): void {
        this.toolbar.textContent = '';
        const buttons = this.viewer?.toolbar() ?? [];
        if (!buttons.length) {
            this.toolbar.hidden = true;
            return;
        }
        this.toolbar.hidden = false;

        const groups = new Map<string, ToolButton[]>();
        for (const button of buttons) {
            const list = groups.get(button.group) ?? [];
            list.push(button);
            groups.set(button.group, list);
        }

        for (const list of groups.values()) {
            const group = el('div', 'tool-group');
            for (const button of list) {
                const node = el('button', `tool-btn${button.active ? ' active' : ''}`);
                node.type = 'button';
                node.title = button.title ?? button.label;
                node.innerHTML = `${icon(button.icon)}<span>${button.label}</span>`;
                node.addEventListener('click', () => {
                    void Promise.resolve(button.onClick()).then(() => {
                        this.renderToolbar();
                        this.renderInspector();
                        this.renderStatus();
                    });
                });
                group.appendChild(node);
            }
            this.toolbar.appendChild(group);
        }
    }

    private renderInspector(): void {
        this.inspectorBody.textContent = '';
        if (!this.viewer) {
            this.inspector.classList.remove('hidden');
            const hint = el('div', 'hint-box');
            hint.innerHTML =
                '<b>Горячие клавиши</b><br><code>F</code> — вписать в окно<br><code>W</code> — каркас (3D)<br>' +
                '<code>E</code> — рёбра (3D)<br><code>G</code> — сетка пола<br><code>Ctrl+O</code> — открыть файл';
            this.inspectorBody.appendChild(this.section('Подсказка', [], undefined, hint));
            return;
        }

        for (const panel of this.viewer.panels()) {
            const list = el('dl');
            for (const item of panel.items) {
                const row = el('div', 'kv');
                row.appendChild(el('dt', undefined, item.label));
                const value = el('dd', item.mono ? 'mono' : undefined, item.value);
                row.appendChild(value);
                list.appendChild(row);
            }
            this.inspectorBody.appendChild(this.section(panel.title, [], panel.note, list));
        }

        const layers = this.viewer.layers?.() ?? [];
        if (layers.length) {
            const container = el('div');
            const head = el('div', 'panel-title');
            head.innerHTML = `<span>Слои · ${layers.length}</span>`;
            const toggles = el('div');
            const showAll = el('button', 'btn btn-sm', 'Все');
            showAll.type = 'button';
            showAll.addEventListener('click', () => {
                for (const layer of layers) this.viewer?.setLayerVisible?.(layer.name, true);
                this.renderInspector();
            });
            const hideAll = el('button', 'btn btn-sm', 'Ничего');
            hideAll.type = 'button';
            hideAll.addEventListener('click', () => {
                for (const layer of layers) this.viewer?.setLayerVisible?.(layer.name, false);
                this.renderInspector();
            });
            toggles.style.display = 'flex';
            toggles.style.gap = '4px';
            toggles.append(showAll, hideAll);
            head.appendChild(toggles);

            const list = el('div', 'layer-list');
            list.style.maxHeight = '260px';
            list.style.overflowY = 'auto';

            for (const layer of layers) {
                const row = el('label', 'layer-row');
                const checkbox = el('input');
                checkbox.type = 'checkbox';
                checkbox.checked = layer.visible;
                checkbox.addEventListener('change', () => {
                    this.viewer?.setLayerVisible?.(layer.name, checkbox.checked);
                });
                const swatch = el('span', 'layer-swatch');
                swatch.style.background = layer.color;
                const name = el('span', 'layer-name', layer.label);
                name.title = layer.label;
                row.append(checkbox, swatch, name);
                list.appendChild(row);
            }
            container.append(head, list);
            this.inspectorBody.appendChild(container);
        }
    }

    private section(title: string, _items: MetaItem[], note: string | undefined, content: HTMLElement): HTMLElement {
        const wrapper = el('div', 'panel-section');
        wrapper.appendChild(el('div', 'panel-title', title));
        wrapper.appendChild(content);
        if (note) {
            const noteBox = el('div', 'hint-box');
            noteBox.style.marginTop = '8px';
            noteBox.textContent = note;
            wrapper.appendChild(noteBox);
        }
        return wrapper;
    }

    private renderStatus(): void {
        this.statusbar.textContent = '';
        const entry = this.files.find((item) => item.id === this.activeId);

        if (!entry) {
            const left = el('span', 'sb-item');
            left.innerHTML = '<span class="sb-dot"></span>файл не выбран';
            this.statusbar.appendChild(left);
            const right = el('span', 'sb-item sb-right', 'файлы не покидают браузер');
            this.statusbar.appendChild(right);
            return;
        }

        const name = el('span', 'sb-item');
        name.innerHTML = `<span class="sb-dot${entry.spec.status === 'warn' ? ' warn' : entry.spec.status === 'no' ? ' err' : ''}"></span><b>${entry.name}</b>`;
        const format = el('span', 'sb-item', `${entry.spec.label} · ${formatBytes(entry.size)}`);
        this.statusbar.append(name, format);

        const status = this.viewer?.statusText?.();
        if (status) this.statusbar.appendChild(el('span', 'sb-item', status));

        const right = el('span', 'sb-item sb-right');
        if (this.coords) {
            right.textContent = `X ${formatNumber(this.coords.x, 3)}   Y ${formatNumber(this.coords.y, 3)}`;
        } else {
            right.textContent = 'Ctrl+O — открыть · F — вписать';
        }
        this.statusbar.appendChild(right);
    }

    /* -------------------------------------------------------------- диалоги */
    private openModal(title: string, content: HTMLElement): void {
        this.modalTitle.textContent = title;
        this.modalBody.textContent = '';
        this.modalBody.appendChild(content);
        if (!this.modal.open) this.modal.showModal();
    }

    private openSamplesDialog(): void {
        const list = el('ul', 'modal-list');
        for (const sample of SAMPLES) {
            const card = el('li');
            const button = el('button', 'sample-card');
            button.type = 'button';
            const text = el('div');
            text.append(el('div', 's-title', sample.title), el('div', 's-desc', sample.desc));
            button.appendChild(text);
            button.addEventListener('click', () => {
                this.modal.close();
                void this.loadSample(sample.file, sample.title);
            });
            card.appendChild(button);
            list.appendChild(card);
        }
        const note = el('p');
        note.textContent =
            'Примеры лежат в папке public/samples и загружаются как обычные файлы — можно заменить их своими или удалить.';
        note.style.marginTop = '14px';
        const content = el('div');
        content.append(list, note);
        this.openModal('Примеры файлов', content);
    }

    private openFormatsDialog(): void {
        const content = el('div');
        const intro = el('p');
        intro.textContent =
            'Что открывается прямо в браузере, без установки программ. Файлы не отправляются на сервер: разбор и рендеринг идут на вашем устройстве.';
        content.appendChild(intro);

        const categories = ['Чертежи', '3D-модели', 'Документы'] as const;
        for (const category of categories) {
            content.appendChild(el('h3', undefined, category));
            const table = el('table', 'format-table');
            const thead = el('thead');
            const headRow = el('tr');
            for (const label of ['Форматы', 'Название', 'Чем открывается', 'Статус']) {
                headRow.appendChild(el('th', undefined, label));
            }
            thead.appendChild(headRow);
            const tbody = el('tbody');

            const inCategory = FORMATS.filter((item) => item.category === category);
            const byLabel = new Map<string, FormatSpec[]>();
            for (const item of inCategory) {
                const list = byLabel.get(item.label) ?? [];
                list.push(item);
                byLabel.set(item.label, list);
            }
            for (const [label, specs] of byLabel) {
                const row = el('tr');
                row.appendChild(el('td', 'ext', specs.map((s) => `.${s.ext}`).join(' ')));
                row.appendChild(el('td', undefined, label));
                row.appendChild(el('td', 'note', specs[0].engine ?? '—'));
                const status = el('td');
                const tag = el(
                    'span',
                    `status-tag ${specs[0].status === 'ok' ? 'ok' : specs[0].status === 'warn' ? 'warn' : 'no'}`,
                    specs[0].status === 'ok' ? 'работает' : specs[0].status === 'warn' ? 'с оговорками' : 'нет',
                );
                status.appendChild(tag);
                row.appendChild(status);
                if (specs[0].hint) row.title = specs[0].hint;
                tbody.appendChild(row);
                if (specs[0].status === 'no' && specs[0].hint) {
                    const hintRow = el('tr');
                    const cell = el('td', 'note', specs[0].hint);
                    cell.colSpan = 4;
                    cell.style.fontSize = '11.5px';
                    hintRow.appendChild(cell);
                    tbody.appendChild(hintRow);
                }
            }
            table.append(thead, tbody);
            content.appendChild(table);
        }

        const tail = el('p');
        tail.style.marginTop = '16px';
        tail.innerHTML =
            '<b>Быстрый путь для «экзотических» форматов:</b> в самой CAD-программе выберите «Сохранить как» → ' +
            'DXF (чертежи) или STEP (модели). Это занимает пару секунд и даёт полный доступ ко всей геометрии.';
        content.appendChild(tail);
        this.openModal('Поддерживаемые форматы', content);
    }

    private openUrlDialog(): void {
        const content = el('div');
        const intro = el('p');
        intro.textContent = 'Вставьте прямую ссылку на файл (dxf, dwg, stl, step, pdf…). Сервер должен разрешать CORS-запросы.';
        const form = el('form', 'url-form');
        const input = el('input', 'input');
        input.type = 'url';
        input.placeholder = 'https://example.com/drawing.dxf';
        const submit = el('button', 'btn btn-primary', 'Открыть');
        submit.type = 'submit';
        form.append(input, submit);
        const status = el('p');
        status.style.fontSize = '12px';

        form.addEventListener('submit', async (event) => {
            event.preventDefault();
            const url = input.value.trim();
            if (!url) return;
            status.textContent = 'Загрузка…';
            try {
                const response = await fetch(url);
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const blob = await response.blob();
                const name = decodeURIComponent(new URL(url).pathname.split('/').pop() || 'file');
                const file = new File([blob], name, { type: blob.type });
                this.modal.close();
                await this.addFiles([file]);
            } catch (error) {
                status.textContent = `Не удалось загрузить: ${(error as Error).message}. Возможно, сервер не отдаёт CORS-заголовки — скачайте файл и перетащите его в окно.`;
            }
        });

        content.append(intro, form, status);
        this.openModal('Открыть по ссылке', content);
        input.focus();
    }

    private async loadSample(file: string, title: string): Promise<void> {
        this.setOverlay('loading', 'Загрузка примера', title);
        try {
            const response = await fetch(`${ASSET}${SAMPLES_BASE}${file}`);
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const blob = await response.blob();
            this.hideOverlay();
            await this.addFiles([new File([blob], file, { type: blob.type })]);
        } catch (error) {
            this.showError('Не удалось загрузить пример', (error as Error).message);
        }
    }

    private renderFormatChips(): void {
        const container = qs('#format-chips');
        const seen = new Set<string>();
        const chips: HTMLElement[] = [];
        for (const spec of FORMATS) {
            if (spec.status === 'no' || seen.has(spec.ext)) continue;
            seen.add(spec.ext);
            chips.push(el('span', 'chip supported', spec.ext));
        }
        for (const unsupported of ['dwf', 'dgn', 'sldprt']) {
            chips.push(el('span', 'chip pending', unsupported));
        }
        container.append(...chips);
    }
}
