/**
 * Просмотр растровых изображений и SVG: колесо — зум, перетаскивание — панорама.
 */
import { formatBytes } from '../lib/utils';
import type { MetaItem, PanelSection, ToolButton, ViewerHandle } from './types';

export class ImageViewer implements ViewerHandle {
    private container: HTMLElement;
    private stage: HTMLElement;
    private img: HTMLImageElement;
    private scale = 1;
    private offsetX = 0;
    private offsetY = 0;
    private dragging = false;
    private start = { x: 0, y: 0 };
    private natural = { width: 0, height: 0 };
    private fileSize = 0;
    private name = '';
    private updateCallback: (() => void) | null = null;
    private keepView = false;
    private currentUrl: string | null = null;

    private note: string | null;

    constructor(container: HTMLElement, url: string, name: string, size: number, note?: string) {
        this.note = note ?? null;
        this.container = container;
        this.fileSize = size;
        this.name = name;

        this.stage = document.createElement('div');
        this.stage.className = 'image-stage';
        this.stage.style.position = 'absolute';
        this.stage.style.inset = '0';
        this.stage.style.overflow = 'hidden';

        if (this.note) {
            const banner = document.createElement('div');
            banner.className = 'image-note-banner';
            banner.style.cssText =
                'position:absolute;top:12px;left:50%;transform:translateX(-50%);background:rgba(15,23,42,0.92);backdrop-filter:blur(8px);border:1px solid #334155;color:#e2e8f0;padding:8px 16px;border-radius:8px;font-size:13px;display:flex;align-items:center;gap:10px;z-index:10;box-shadow:0 4px 16px rgba(0,0,0,0.4);max-width:92%;text-align:center;pointer-events:auto;';
            banner.textContent = this.note;
            this.stage.appendChild(banner);
        }

        this.img = document.createElement('img');
        this.img.src = url;
        this.img.alt = name;
        this.img.draggable = false;
        this.img.className = 'image-content';
        this.currentUrl = url;
        this.img.onload = () => {
            this.natural = { width: this.img.naturalWidth, height: this.img.naturalHeight };
            if (this.keepView) {
                // смена изображения (переключение слоёв): сохраняем масштаб и положение
                this.keepView = false;
                this.applyTransform();
            } else {
                this.fit();
            }
            this.updateCallback?.();
        };

        this.stage.appendChild(this.img);
        container.appendChild(this.stage);

        this.img.addEventListener('pointerdown', (event) => {
            this.dragging = true;
            this.start = { x: event.clientX - this.offsetX, y: event.clientY - this.offsetY };
            this.img.setPointerCapture(event.pointerId);
            this.stage.classList.add('grabbing');
        });
        this.img.addEventListener('pointermove', (event) => {
            if (!this.dragging) return;
            this.offsetX = event.clientX - this.start.x;
            this.offsetY = event.clientY - this.start.y;
            this.applyTransform();
        });
        const stop = () => {
            this.dragging = false;
            this.stage.classList.remove('grabbing');
        };
        this.img.addEventListener('pointerup', stop);
        this.img.addEventListener('pointercancel', stop);
        this.stage.addEventListener(
            'wheel',
            (event) => {
                event.preventDefault();
                const factor = event.deltaY < 0 ? 1.12 : 1 / 1.12;
                this.scale = Math.min(Math.max(this.scale * factor, 0.05), 20);
                this.applyTransform();
            },
            { passive: false },
        );
    }

    private applyTransform(): void {
        // изображение абсолютно позиционировано в левом верхнем углу сцены и центрируется расчётом:
        // иначе большой исходный размер (например, лист EMF 3179 px) уходит за пределы видимой области
        const box = this.stage.getBoundingClientRect();
        const w = this.natural.width * this.scale, h = this.natural.height * this.scale;
        const baseX = (box.width - w) / 2, baseY = (box.height - h) / 2;
        this.img.style.position = 'absolute';
        this.img.style.left = '0px';
        this.img.style.top = '0px';
        this.img.style.transformOrigin = '0 0';
        this.img.style.transform = `translate(${baseX + this.offsetX}px, ${baseY + this.offsetY}px) scale(${this.scale})`;
    }

    fit(): void {
        const box = this.stage.getBoundingClientRect();
        if (!this.natural.width || !box.width) return;
        const scale = Math.min((box.width - 40) / this.natural.width, (box.height - 40) / this.natural.height);
        this.scale = Math.max(0.02, Math.min(scale, 8));
        this.offsetX = 0;
        this.offsetY = 0;
        this.applyTransform();
    }

    /** Подменяет изображение, сохраняя текущий масштаб и положение. */
    setSource(url: string): void {
        this.keepView = true;
        const previous = this.currentUrl;
        this.currentUrl = url;
        this.img.src = url;
        if (previous && previous !== url) URL.revokeObjectURL(previous);
    }

    resize(): void {
        /* «по размеру» пересчитываем только по кнопке */
    }

    panels(): PanelSection[] {
        const items: MetaItem[] = [
            ...(this.note ? [{ label: 'Режим', value: this.note }] : []),
            {
                label: 'Пиксели',
                value: this.natural.width ? `${this.natural.width} × ${this.natural.height}` : '—',
                mono: true,
            },
            { label: 'Размер', value: formatBytes(this.fileSize) },
            { label: 'Масштаб', value: `${Math.round(this.scale * 100)}%`, mono: true },
        ];
        return [{ title: this.name.split('.').pop()?.toUpperCase() ?? 'Изображение', items }];
    }

    toolbar(): ToolButton[] {
        return [
            { id: 'fit', label: 'Вписать', icon: 'fit', group: 'view', onClick: () => this.fit() },
            {
                id: 'zoom-in', label: 'Крупнее', icon: 'zoom-in', group: 'view',
                onClick: () => {
                    this.scale = Math.min(this.scale * 1.25, 20);
                    this.applyTransform();
                },
            },
            {
                id: 'zoom-out', label: 'Мельче', icon: 'zoom-out', group: 'view',
                onClick: () => {
                    this.scale = Math.max(this.scale / 1.25, 0.05);
                    this.applyTransform();
                },
            },
        ];
    }

    statusText(): string {
        return `${this.natural.width}×${this.natural.height} · ${Math.round(this.scale * 100)}%`;
    }

    async screenshot(): Promise<Blob | null> {
        return null;
    }

    onUpdate(callback: () => void): void {
        this.updateCallback = callback;
    }

    destroy(): void {
        this.img.src = '';
        this.container.innerHTML = '';
    }
}
