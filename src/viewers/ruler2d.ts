/**
 * Интерактивная линейка для 2D-чертежей: клики задают точки, между ними
 * показываются длина, ΔX, ΔY и угол; привязки подсвечиваются маркером
 * (конечная точка, середина, центр, пересечение и т.д.).
 *
 * Оверлей — отдельный <canvas> поверх WebGL-канваса dxf-viewer; события мыши
 * слушаются на контейнере, поэтому панорамирование колёсиком/перетаскиванием
 * продолжает работать как обычно.
 */
import { DEFAULT_SNAP_OPTIONS, SNAP_LABELS, SNAP_ORDER, SnapIndex, type SnapHit, type SnapKind, type SnapOptions, type Vec } from './snap';

export interface RulerHost {
    container: HTMLElement;
    /** Координаты контейнера (px) → координаты чертежа. */
    toWorld(x: number, y: number): Vec;
    /** Координаты чертежа → координаты контейнера (px). */
    toPx(x: number, y: number): Vec;
    /** Сколько px в одной единице чертежа. */
    pxPerUnit(): number;
    /** Ленивое построение индекса привязок. */
    index(): SnapIndex;
    /** Подпись единиц (например, «мм») или пустая строка. */
    unitShort(): string;
    /** Меняется при панораме/масштабировании — для перерисовки. */
    viewSignature(): string;
}

const COLORS: Record<SnapKind, string> = {
    end: '#3fb950',
    mid: '#58d5ff',
    center: '#3fb950',
    quad: '#e3b341',
    int: '#f778ba',
    node: '#3fb950',
    ins: '#a5d6ff',
    perp: '#bc8cff',
    tan: '#ffa657',
    near: '#39c5cf',
    grid: '#8b949e',
};

const SNAP_HIT_PX = 12; // радиус захвата привязки на экране

export class Ruler2D {
    private host: RulerHost;
    private onChange: () => void;
    private canvas: HTMLCanvasElement;
    private ctx: CanvasRenderingContext2D;
    private panel: HTMLElement;
    private checks: { kind: SnapKind | 'ortho' | 'polar'; input: HTMLInputElement }[] = [];
    private cursor: Vec | null = null;
    private hit: SnapHit | null = null;
    private downAt: { x: number; y: number } | null = null;
    private lastKey = '';
    private raf = 0;
    private destroyed = false;

    /** Линейка активна: клики ставят точки */
    active = false;
    /** Привязки включены (F3) */
    snapOn = true;
    /** Панель настроек привязок открыта */
    panelOpen = false;
    options: SnapOptions = DEFAULT_SNAP_OPTIONS();
    /** Завершённые измерения */
    private measures: Vec[][] = [];
    /** Текущее (незавершённое) измерение */
    private current: Vec[] = [];

    constructor(host: RulerHost, onChange: () => void) {
        this.host = host;
        this.onChange = onChange;

        this.canvas = document.createElement('canvas');
        this.canvas.className = 'ruler-overlay';
        host.container.appendChild(this.canvas);
        this.ctx = this.canvas.getContext('2d')!;

        this.panel = document.createElement('div');
        this.panel.className = 'snap-panel';
        this.panel.hidden = true;
        host.container.appendChild(this.panel);
        this.buildPanel();

        const c = host.container;
        c.addEventListener('pointermove', this.onMove);
        c.addEventListener('pointerleave', this.onLeave);
        c.addEventListener('pointerdown', this.onDown);
        c.addEventListener('pointerup', this.onUp);
        c.addEventListener('dblclick', this.onDblClick);
        c.addEventListener('contextmenu', this.onContext);
        window.addEventListener('keydown', this.onKey);
        this.loop();
    }

    /* ------------------------------------------------------------ состояние */

    toggleActive(force?: boolean): void {
        this.active = force ?? !this.active;
        if (!this.active) this.current = [];
        this.lastKey = '';
        this.onChange();
    }

    togglePanel(force?: boolean): void {
        this.panelOpen = force ?? !this.panelOpen;
        this.panel.hidden = !this.panelOpen;
        this.onChange();
    }

    toggleSnap(force?: boolean): void {
        this.snapOn = force ?? !this.snapOn;
        this.lastKey = '';
        this.onChange();
    }

    clear(): void {
        this.measures = [];
        this.current = [];
        this.lastKey = '';
        this.onChange();
    }

    hasMeasures(): boolean {
        return this.measures.length > 0 || this.current.length > 0;
    }

    /** Текст для статусбара */
    statusText(): string {
        if (!this.active) return '';
        const parts = ['линейка'];
        if (this.snapOn) parts.push('привязки вкл.');
        if (this.options.ortho) parts.push('ORTHO');
        if (this.options.polar) parts.push('POLAR');
        return parts.join(' · ');
    }

    /* -------------------------------------------------------- ввод */

    private localPoint(e: PointerEvent | MouseEvent): Vec {
        const r = this.host.container.getBoundingClientRect();
        return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    private onMove = (e: PointerEvent): void => {
        if (this.destroyed) return;
        this.cursor = this.localPoint(e);
    };

    private onLeave = (): void => {
        this.cursor = null;
    };

    private onDown = (e: PointerEvent): void => {
        if (e.button !== 0) return;
        this.downAt = this.localPoint(e);
    };

    private onUp = (e: PointerEvent): void => {
        if (e.button !== 0 || !this.downAt || !this.active) {
            this.downAt = null;
            return;
        }
        const p = this.localPoint(e);
        const moved = Math.hypot(p.x - this.downAt.x, p.y - this.downAt.y);
        this.downAt = null;
        if (moved > 4) return; // это было панорамирование
        this.addPoint();
    };

    private onDblClick = (): void => {
        if (!this.active) return;
        this.finish();
    };

    private onContext = (e: Event): void => {
        if (!this.active) return;
        e.preventDefault();
        this.finish();
    };

    private onKey = (e: KeyboardEvent): void => {
        if (this.destroyed) return;
        if (e.target instanceof HTMLInputElement) return;
        if (e.ctrlKey || e.metaKey || e.altKey) return;
        const key = e.key.toLowerCase();
        if (key === 'm') {
            this.toggleActive();
        } else if (key === 'f3') {
            e.preventDefault();
            this.toggleSnap();
        } else if (key === 'f8') {
            e.preventDefault();
            this.options.ortho = !this.options.ortho;
            if (this.options.ortho) this.options.polar = false;
            this.lastKey = '';
            this.onChange();
        } else if (key === 'f10') {
            e.preventDefault();
            this.options.polar = !this.options.polar;
            if (this.options.polar) this.options.ortho = false;
            this.lastKey = '';
            this.onChange();
        } else if (!this.active) {
            return;
        } else if (key === 'escape') {
            if (this.current.length) this.finish();
            else this.toggleActive(false);
        } else if (key === 'enter') {
            this.finish();
        } else if (key === 'backspace') {
            e.preventDefault();
            this.current.pop();
            this.lastKey = '';
            this.onChange();
        }
    };

    private addPoint(): void {
        this.updateHit();
        if (!this.hit) return;
        const p = { x: this.hit.x, y: this.hit.y };
        const last = this.current[this.current.length - 1];
        if (last && Math.hypot(last.x - p.x, last.y - p.y) < 1e-12) return;
        this.current.push(p);
        this.lastKey = '';
        this.onChange();
    }

    private finish(): void {
        if (this.current.length >= 2) this.measures.push(this.current);
        this.current = [];
        this.lastKey = '';
        this.onChange();
    }

    /* ---------------------------------------------------- расчёт привязки */

    private updateHit(): void {
        if (!this.active || !this.cursor) {
            this.hit = null;
            return;
        }
        const raw = this.host.toWorld(this.cursor.x, this.cursor.y);
        const last = this.current[this.current.length - 1] ?? null;
        const ppu = this.host.pxPerUnit();
        const tol = ppu > 0 ? SNAP_HIT_PX / ppu : 0;
        if (this.snapOn) {
            this.hit = this.host.index().resolve(raw, tol, last, this.options);
        } else {
            const noSnap: SnapOptions = { ...this.options, kinds: new Set<SnapKind>(), grid: 0 };
            this.hit = this.host.index().resolve(raw, 0, last, noSnap);
        }
    }

    /* ------------------------------------------------------- отрисовка */

    private loop = (): void => {
        if (this.destroyed) return;
        this.raf = requestAnimationFrame(this.loop);
        const key = [
            this.host.viewSignature(),
            this.cursor ? `${this.cursor.x.toFixed(1)},${this.cursor.y.toFixed(1)}` : '-',
            this.active ? 1 : 0,
            this.snapOn ? 1 : 0,
            this.options.ortho ? 1 : 0,
            this.options.polar ? 1 : 0,
            this.options.grid,
            [...this.options.kinds].join(''),
            this.measures.length,
            this.current.length,
            this.current.map((p) => `${p.x},${p.y}`).join(';'),
        ].join('|');
        if (key === this.lastKey) return;
        this.lastKey = key;
        this.updateHit();
        this.draw();
    };

    /** Рисует оверлей; нужен и для снимка экрана. */
    draw(): void {
        const c = this.host.container;
        const w = c.clientWidth;
        const h = c.clientHeight;
        const dpr = window.devicePixelRatio || 1;
        if (this.canvas.width !== Math.floor(w * dpr) || this.canvas.height !== Math.floor(h * dpr)) {
            this.canvas.width = Math.max(1, Math.floor(w * dpr));
            this.canvas.height = Math.max(1, Math.floor(h * dpr));
            this.canvas.style.width = `${w}px`;
            this.canvas.style.height = `${h}px`;
        }
        const ctx = this.ctx;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, w, h);

        const unit = this.host.unitShort();
        const pts = (list: Vec[]) => list.map((p) => this.host.toPx(p.x, p.y));

        // завершённые измерения
        for (const m of this.measures) this.drawPolyline(pts(m), '#f0b429', false, unit);

        if (!this.active) return;

        // текущее измерение + резинка до курсора
        const cur = pts(this.current);
        if (cur.length) this.drawPolyline(cur, '#58a6ff', false, unit);

        if (!this.hit || !this.cursor) return;
        const hp = this.host.toPx(this.hit.x, this.hit.y);

        // направляющие через точку привязки
        if (this.snapOn && this.hit.kind !== 'free') {
            ctx.save();
            ctx.strokeStyle = 'rgba(88,166,255,.28)';
            ctx.setLineDash([4, 4]);
            ctx.lineWidth = 1;
            ctx.beginPath();
            ctx.moveTo(hp.x, 0);
            ctx.lineTo(hp.x, h);
            ctx.moveTo(0, hp.y);
            ctx.lineTo(w, hp.y);
            ctx.stroke();
            ctx.restore();
        }

        if (cur.length) {
            const last = cur[cur.length - 1];
            // резинка
            this.drawSegment(last, hp, unit, true);
        }

        this.drawHitMarker(hp, this.hit.kind);
        this.drawInfo(hp, unit);
    }

    private drawPolyline(points: Vec[], color: string, dashed: boolean, unit: string): void {
        if (points.length === 0) return;
        const ctx = this.ctx;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.6;
        if (dashed) ctx.setLineDash([6, 4]);
        ctx.beginPath();
        points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
        ctx.stroke();
        for (const p of points) {
            ctx.beginPath();
            ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
            ctx.fill();
        }
        ctx.restore();
        for (let i = 1; i < points.length; i++) this.drawSegmentLabel(points[i - 1], points[i], unit);
    }

    private drawSegment(a: Vec, b: Vec, unit: string, rubber: boolean): void {
        const ctx = this.ctx;
        ctx.save();
        ctx.strokeStyle = '#58a6ff';
        ctx.lineWidth = 1.4;
        ctx.setLineDash(rubber ? [6, 4] : []);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y);
        ctx.lineTo(b.x, b.y);
        ctx.stroke();
        ctx.restore();
        this.drawSegmentLabel(a, b, unit);
    }

    private drawSegmentLabel(a: Vec, b: Vec, unit: string): void {
        const ppu = this.host.pxPerUnit();
        if (!ppu) return;
        const len = Math.hypot(a.x - b.x, a.y - b.y);
        const text = `${fmt(len / ppu)}${unit ? ' ' + unit : ''}`;
        this.label((a.x + b.x) / 2, (a.y + b.y) / 2, text);
    }

    private label(x: number, y: number, text: string): void {
        const ctx = this.ctx;
        ctx.save();
        ctx.font = '12px "Segoe UI", system-ui, sans-serif';
        const tw = ctx.measureText(text).width;
        const pad = 4;
        ctx.fillStyle = 'rgba(13,17,23,.88)';
        ctx.strokeStyle = 'rgba(240,180,41,.5)';
        ctx.lineWidth = 1;
        roundRect(ctx, x - tw / 2 - pad, y - 9, tw + pad * 2, 18, 4);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#f0f6fc';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x, y);
        ctx.restore();
    }

    private drawHitMarker(p: Vec, kind: SnapHit['kind']): void {
        const ctx = this.ctx;
        const s = 7;
        ctx.save();
        const color = kind === 'free' ? '#e6edf3' : kind in COLORS ? COLORS[kind as SnapKind] : '#e6edf3';
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.lineWidth = 1.8;
        switch (kind) {
            case 'end':
            case 'node':
            case 'ins':
                ctx.strokeRect(p.x - s, p.y - s, s * 2, s * 2);
                break;
            case 'mid':
                ctx.beginPath();
                ctx.moveTo(p.x, p.y - s);
                ctx.lineTo(p.x + s, p.y + s);
                ctx.lineTo(p.x - s, p.y + s);
                ctx.closePath();
                ctx.stroke();
                break;
            case 'center':
                ctx.beginPath();
                ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
                ctx.stroke();
                break;
            case 'quad':
                ctx.beginPath();
                ctx.moveTo(p.x, p.y - s);
                ctx.lineTo(p.x + s, p.y);
                ctx.lineTo(p.x, p.y + s);
                ctx.lineTo(p.x - s, p.y);
                ctx.closePath();
                ctx.stroke();
                break;
            case 'int':
                ctx.beginPath();
                ctx.moveTo(p.x - s, p.y - s);
                ctx.lineTo(p.x + s, p.y + s);
                ctx.moveTo(p.x + s, p.y - s);
                ctx.lineTo(p.x - s, p.y + s);
                ctx.stroke();
                break;
            case 'perp':
                ctx.beginPath();
                ctx.moveTo(p.x - s, p.y + s);
                ctx.lineTo(p.x - s, p.y - s);
                ctx.lineTo(p.x + s, p.y - s);
                ctx.stroke();
                break;
            case 'tan':
                ctx.beginPath();
                ctx.arc(p.x, p.y, s, 0, Math.PI * 2);
                ctx.stroke();
                ctx.beginPath();
                ctx.moveTo(p.x - s - 3, p.y + s);
                ctx.lineTo(p.x + s + 3, p.y + s);
                ctx.stroke();
                break;
            case 'near':
                ctx.beginPath();
                ctx.moveTo(p.x - s, p.y - s);
                ctx.lineTo(p.x + s, p.y - s);
                ctx.lineTo(p.x - s, p.y + s);
                ctx.lineTo(p.x + s, p.y + s);
                ctx.closePath();
                ctx.stroke();
                break;
            case 'grid':
                ctx.beginPath();
                ctx.moveTo(p.x - s, p.y);
                ctx.lineTo(p.x + s, p.y);
                ctx.moveTo(p.x, p.y - s);
                ctx.lineTo(p.x, p.y + s);
                ctx.stroke();
                break;
            default:
                ctx.beginPath();
                ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
                ctx.fill();
        }
        ctx.restore();
        if (kind !== 'free' && kind !== 'ortho' && kind !== 'polar' && kind in SNAP_LABELS) {
            this.tag(p.x + 14, p.y - 14, SNAP_LABELS[kind as SnapKind], color);
        } else if (kind === 'ortho' || kind === 'polar') {
            this.tag(p.x + 14, p.y - 14, kind === 'ortho' ? 'ORTHO' : 'POLAR', '#e6edf3');
        }
    }

    private tag(x: number, y: number, text: string, color: string): void {
        const ctx = this.ctx;
        ctx.save();
        ctx.font = '11px "Segoe UI", system-ui, sans-serif';
        const tw = ctx.measureText(text).width;
        ctx.fillStyle = 'rgba(13,17,23,.9)';
        roundRect(ctx, x, y - 8, tw + 10, 16, 4);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.textBaseline = 'middle';
        ctx.fillText(text, x + 5, y);
        ctx.restore();
    }

    private drawInfo(p: Vec, unit: string): void {
        const ppu = this.host.pxPerUnit();
        const world = this.hit ? { x: this.hit.x, y: this.hit.y } : null;
        if (!world || !ppu) return;
        const rows: string[] = [];
        const u = unit ? ` ${unit}` : '';
        const last = this.current[this.current.length - 1];
        if (last) {
            const dx = world.x - last.x;
            const dy = world.y - last.y;
            const len = Math.hypot(dx, dy);
            const ang = (Math.atan2(dy, dx) * 180) / Math.PI;
            rows.push(`Длина: ${fmt(len)}${u}`);
            rows.push(`ΔX: ${fmt(dx)}  ΔY: ${fmt(dy)}`);
            rows.push(`Угол: ${fmt(normDeg(ang))}°`);
            let total = 0;
            for (let i = 1; i < this.current.length; i++) {
                total += Math.hypot(this.current[i].x - this.current[i - 1].x, this.current[i].y - this.current[i - 1].y);
            }
            total += len;
            if (this.current.length >= 2) rows.push(`Всего: ${fmt(total)}${u}`);
        } else {
            rows.push(`X: ${fmt(world.x)}  Y: ${fmt(world.y)}${u}`);
        }
        rows.push(
            this.current.length
                ? 'клик — точка · Enter/ПКМ — завершить · Esc — отмена'
                : 'клик — первая точка · Esc — выйти из линейки',
        );

        const ctx = this.ctx;
        ctx.save();
        ctx.font = '12px "Segoe UI", system-ui, sans-serif';
        const widths = rows.map((r) => ctx.measureText(r).width);
        const bw = Math.max(...widths) + 16;
        const bh = rows.length * 17 + 10;
        let x = p.x + 18;
        let y = p.y + 18;
        const W = this.host.container.clientWidth;
        const H = this.host.container.clientHeight;
        if (x + bw > W - 8) x = p.x - bw - 18;
        if (y + bh > H - 8) y = p.y - bh - 18;
        ctx.fillStyle = 'rgba(13,17,23,.92)';
        ctx.strokeStyle = 'rgba(88,166,255,.5)';
        roundRect(ctx, x, y, bw, bh, 6);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#e6edf3';
        ctx.textBaseline = 'top';
        rows.forEach((r, i) => {
            ctx.fillStyle = i === rows.length - 1 ? '#8b949e' : '#e6edf3';
            ctx.font = i === rows.length - 1 ? '11px "Segoe UI", system-ui, sans-serif' : '12px "Segoe UI", system-ui, sans-serif';
            ctx.fillText(r, x + 8, y + 6 + i * 17);
        });
        ctx.restore();
    }

    /* ------------------------------------------------------------ панель */

    private buildPanel(): void {
        const p = this.panel;
        p.addEventListener('pointerdown', (e) => e.stopPropagation());
        p.addEventListener('dblclick', (e) => e.stopPropagation());
        const head = document.createElement('div');
        head.className = 'snap-head';
        head.innerHTML = '<span>Привязки</span>';
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'icon-btn';
        close.textContent = '×';
        close.title = 'Скрыть панель';
        close.addEventListener('click', () => this.togglePanel(false));
        head.appendChild(close);
        p.appendChild(head);

        const grid = document.createElement('div');
        grid.className = 'snap-grid';
        const mkCheck = (label: string, checked: () => boolean, set: (v: boolean) => void) => {
            const row = document.createElement('label');
            row.className = 'snap-check';
            const input = document.createElement('input');
            input.type = 'checkbox';
            input.checked = checked();
            input.addEventListener('change', () => {
                set(input.checked);
                this.lastKey = '';
                this.onChange();
            });
            row.appendChild(input);
            row.append(label);
            grid.appendChild(row);
            return input;
        };
        const addKind = (kind: SnapKind) => {
            const input = mkCheck(
                SNAP_LABELS[kind],
                () => this.options.kinds.has(kind),
                (v) => (v ? this.options.kinds.add(kind) : this.options.kinds.delete(kind)),
            );
            this.checks.push({ kind, input });
        };
        for (const kind of SNAP_ORDER.filter((k) => k !== 'grid')) addKind(kind);
        addKind('grid');
        const ortho = mkCheck(
            'Ортогонально (F8)',
            () => this.options.ortho,
            (v) => {
                this.options.ortho = v;
                if (v) this.options.polar = false;
            },
        );
        const polar = mkCheck(
            'Полярно, 45° (F10)',
            () => this.options.polar,
            (v) => {
                this.options.polar = v;
                if (v) this.options.ortho = false;
            },
        );
        this.checks.push({ kind: 'ortho', input: ortho }, { kind: 'polar', input: polar });
        p.appendChild(grid);

        const stepRow = document.createElement('label');
        stepRow.className = 'snap-step';
        stepRow.append('Шаг сетки ');
        const step = document.createElement('input');
        step.type = 'number';
        step.min = '0.001';
        step.step = 'any';
        step.value = String(this.options.grid);
        step.addEventListener('change', () => {
            const v = Number(step.value);
            if (v > 0) this.options.grid = v;
            this.lastKey = '';
            this.onChange();
        });
        stepRow.appendChild(step);
        p.appendChild(stepRow);

        const actions = document.createElement('div');
        actions.className = 'snap-actions';
        const all = document.createElement('button');
        all.type = 'button';
        all.className = 'btn btn-sm';
        all.textContent = 'Все';
        all.addEventListener('click', () => {
            SNAP_ORDER.forEach((k) => this.options.kinds.add(k));
            this.refreshPanel();
        });
        const none = document.createElement('button');
        none.type = 'button';
        none.className = 'btn btn-sm';
        none.textContent = 'Ничего';
        none.addEventListener('click', () => {
            this.options.kinds.clear();
            this.refreshPanel();
        });
        actions.append(all, none);
        p.appendChild(actions);

        const hint = document.createElement('div');
        hint.className = 'snap-hint';
        hint.textContent = 'Шорткаты: M — линейка · F3 — привязки · F8 — ORTHO · F10 — POLAR · Backspace — отменить точку';
        p.appendChild(hint);
    }

    /** Синхронизирует чекбоксы панели с состоянием (после «Все/Ничего»). */
    private refreshPanel(): void {
        for (const { kind, input } of this.checks) {
            if (kind === 'ortho') input.checked = this.options.ortho;
            else if (kind === 'polar') input.checked = this.options.polar;
            else input.checked = this.options.kinds.has(kind);
        }
        this.lastKey = '';
        this.onChange();
    }

    /* ----------------------------------------------------------- очистка */

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        cancelAnimationFrame(this.raf);
        const c = this.host.container;
        c.removeEventListener('pointermove', this.onMove);
        c.removeEventListener('pointerleave', this.onLeave);
        c.removeEventListener('pointerdown', this.onDown);
        c.removeEventListener('pointerup', this.onUp);
        c.removeEventListener('dblclick', this.onDblClick);
        c.removeEventListener('contextmenu', this.onContext);
        window.removeEventListener('keydown', this.onKey);
        this.canvas.remove();
        this.panel.remove();
    }

    /** Оверлей для снимка экрана (его же рисует draw()). */
    overlayCanvas(): HTMLCanvasElement {
        this.draw();
        return this.canvas;
    }
}

function fmt(v: number): string {
    if (!Number.isFinite(v)) return '—';
    const abs = Math.abs(v);
    const digits = abs >= 100 ? 2 : abs >= 1 ? 3 : 4;
    return v.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

function normDeg(a: number): number {
    let d = a % 360;
    if (d < 0) d += 360;
    return d;
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
}
