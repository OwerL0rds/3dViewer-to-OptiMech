/**
 * Просмотр PDF (сканы чертежей, экспорт из CAD) на pdf.js.
 * Страницы рендерятся в canvas с учётом devicePixelRatio — линии остаются резкими при зуме.
 */
import { formatBytes } from '../lib/utils';
import type { MetaItem, PanelSection, ToolButton, ViewerHandle } from './types';

const MAX_PAGES = 60;

export class PdfViewer implements ViewerHandle {
    private container: HTMLElement;
    private scroll: HTMLElement;
    private pagesHost: HTMLElement;
    private doc: any;
    /** масштаб относительно «вписать по ширине»: 1 = по ширине */
    private zoom = 1;
    private fitScale = 1;
    private pageCount = 0;
    private renderToken = 0;
    private destroyed = false;

    private constructor(container: HTMLElement, doc: any, pageCount: number, size: number) {
        this.container = container;
        this.doc = doc;
        this.pageCount = pageCount;
        this.fileSize = size;

        this.scroll = document.createElement('div');
        this.scroll.className = 'pdf-scroll';
        this.pagesHost = document.createElement('div');
        this.pagesHost.className = 'pdf-pages';
        this.scroll.appendChild(this.pagesHost);
        container.appendChild(this.scroll);
    }

    private fileSize = 0;

    static async create(container: HTMLElement, data: ArrayBuffer, onStatus: (text: string) => void): Promise<PdfViewer> {
        onStatus('Загрузка pdf.js…');
        const pdfjs = await import('pdfjs-dist');
        const worker = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default;

        onStatus('Разбор PDF…');
        const doc = await pdfjs.getDocument({ data: new Uint8Array(data) }).promise;
        const viewer = new PdfViewer(container, doc, doc.numPages, data.byteLength);
        // ждём кадр, чтобы контейнер получил реальные размеры
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await viewer.render();
        return viewer;
    }

    private async render(): Promise<void> {
        const token = ++this.renderToken;
        this.pagesHost.textContent = '';

        const first = await this.doc.getPage(1);
        const baseViewport = first.getViewport({ scale: 1 });
        const available = Math.max(320, this.scroll.clientWidth - 36);
        this.fitScale = available / baseViewport.width;
        const scale = this.fitScale * this.zoom;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const total = Math.min(this.pageCount, MAX_PAGES);

        for (let number = 1; number <= total; number++) {
            if (token !== this.renderToken || this.destroyed) return;
            const page = number === 1 ? first : await this.doc.getPage(number);
            const viewport = page.getViewport({ scale: scale * dpr });
            const canvas = document.createElement('canvas');
            canvas.width = Math.floor(viewport.width);
            canvas.height = Math.floor(viewport.height);
            canvas.style.width = `${Math.floor(viewport.width / dpr)}px`;
            canvas.style.height = `${Math.floor(viewport.height / dpr)}px`;
            canvas.className = 'pdf-page';

            const context = canvas.getContext('2d');
            if (!context) continue;
            context.fillStyle = '#fff';
            context.fillRect(0, 0, canvas.width, canvas.height);
            await page.render({ canvasContext: context, viewport }).promise;

            const wrapper = document.createElement('div');
            wrapper.className = 'pdf-page-wrap';
            wrapper.appendChild(canvas);
            if (this.pageCount > 1) {
                const label = document.createElement('div');
                label.className = 'pdf-page-label';
                label.textContent = `${number} / ${this.pageCount}`;
                wrapper.appendChild(label);
            }
            this.pagesHost.appendChild(wrapper);
        }
    }

    private setZoom(next: number): void {
        this.zoom = Math.min(Math.max(next, 0.15), 12);
        void this.render();
    }

    fit(): void {
        this.zoom = 1;
        void this.render();
    }

    resize(): void {
        if (!this.scroll.clientWidth) return;
        void this.render();
    }

    panels(): PanelSection[] {
        const items: MetaItem[] = [
            { label: 'Страниц', value: String(this.pageCount) },
            { label: 'Размер', value: formatBytes(this.fileSize) },
            { label: 'Масштаб', value: `${Math.round(this.zoom * 100)}% от ширины`, mono: true },
        ];
        if (this.pageCount > MAX_PAGES) {
            items.push({ label: 'Показано', value: `первые ${MAX_PAGES} стр.` });
        }
        return [{ title: 'Документ', items }];
    }

    toolbar(): ToolButton[] {
        return [
            { id: 'fit', label: 'По ширине', icon: 'fit', group: 'view', title: 'Вписать страницу по ширине', onClick: () => this.fit() },
            { id: 'zoom-in', label: 'Крупнее', icon: 'zoom-in', group: 'view', title: 'Увеличить (+)', onClick: () => this.setZoom(this.zoom * 1.25) },
            { id: 'zoom-out', label: 'Мельче', icon: 'zoom-out', group: 'view', title: 'Уменьшить (−)', onClick: () => this.setZoom(this.zoom / 1.25) },
        ];
    }

    statusText(): string {
        return `страниц: ${this.pageCount} · масштаб ${Math.round(this.zoom * 100)}% от ширины`;
    }

    async screenshot(): Promise<Blob | null> {
        return null;
    }

    destroy(): void {
        this.destroyed = true;
        this.renderToken++;
        void this.doc?.destroy?.();
        this.container.innerHTML = '';
    }
}
