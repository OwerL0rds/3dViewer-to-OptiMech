/**
 * Локальный перевод Autodesk Inventor (.ipt / .iam) в STEP.
 *
 * Декодер (открытый cadmpeg, Apache-2.0) собран в WebAssembly и работает в
 * отдельном потоке (ipt2step.worker.ts). Файл читается прямо в этой вкладке
 * браузера и никуда не отправляется. Дальше STEP открывается OpenCascade.
 *
 * Сборка (.iam) открывается так: декодер отдаёт размещения деталей, каждая
 * деталь переводится отдельно, а просмотрщик ставит её на место по матрице.
 */
import { OpenError } from './openError';

export type ProgressCallback = (text: string, percent?: number) => void;

export interface AssemblyPlacement {
    /** Имя файла детали, как оно записано в сборке (например, «Пружина.ipt»). */
    file: string;
    /** Матрица 4×4 в порядке столбцов (как у three.js), либо null: без смещения. */
    matrix: number[] | null;
}

export interface AssemblyPlan {
    placements: AssemblyPlacement[];
    warnings: string[];
}

/* ----------------------------------------------------- воркер и оценка времени */

const RATE_KEY = 'arena.ipt2step.rate';
/** Байт в миллисекунду для первого запуска (около 0,3 МБ/с, с запасом). */
const DEFAULT_RATE = 300;

let worker: Worker | null = null;
let seq = 0;
const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();

function getWorker(): Worker {
    if (!worker) {
        worker = new Worker(new URL('./ipt2step.worker.ts', import.meta.url), { type: 'module' });
        worker.onmessage = (event: MessageEvent<{ id: number; ok: boolean; data?: unknown; error?: string }>) => {
            const { id, ok, data, error } = event.data;
            const entry = pending.get(id);
            if (!entry) return;
            pending.delete(id);
            if (ok) entry.resolve(data);
            else entry.reject(new OpenError('Не удалось открыть файл Inventor', error ?? 'Неизвестная ошибка'));
        };
        worker.onerror = (event) => {
            const error = new OpenError(
                'Декодер Inventor не загрузился',
                event.message || 'Не найден модуль ipt2step в public/vendor/ipt2step.',
            );
            for (const entry of pending.values()) entry.reject(error);
            pending.clear();
            worker?.terminate();
            worker = null;
        };
    }
    return worker;
}

/**
 * Адрес WASM-модуля считаем в основной странице: относительный BASE_URL ('./') внутри воркера
 * разрешается от каталога assets/ и даёт несуществующий путь assets/vendor/ipt2step/ipt2step.js.
 */
const VENDOR_BASE = import.meta.env.VITE_VENDOR_BASE ?? 'vendor/';
function ipt2stepModuleUrl(): string {
    const relative = VENDOR_BASE ? `${VENDOR_BASE}ipt2step/ipt2step.js` : 'ipt2step.js';
    return new URL(`${import.meta.env.BASE_URL}${relative}`, location.href).href;
}

function callWorker<T>(op: 'step' | 'placements', bytes: Uint8Array): Promise<T> {
    const id = ++seq;
    const target = getWorker();
    const buffer = bytes.slice().buffer;
    return new Promise<T>((resolve, reject) => {
        pending.set(id, { resolve: resolve as (value: unknown) => void, reject });
        target.postMessage({ id, op, bytes: buffer, moduleUrl: ipt2stepModuleUrl() }, [buffer]);
    });
}

function currentRate(): number {
    const stored = Number(localStorage.getItem(RATE_KEY));
    return stored > 0 ? stored : DEFAULT_RATE;
}

function remember(bytes: number, ms: number): void {
    if (ms < 200) return;
    try {
        const measured = bytes / ms;
        localStorage.setItem(RATE_KEY, String(currentRate() * 0.6 + measured * 0.4));
    } catch {
        // режим без хранилища: оценка просто не запоминается
    }
}

/** Человеческая запись оставшегося времени: «~12 с», «~2 мин 5 с». */
export function formatEta(seconds: number): string {
    const s = Math.max(1, Math.round(seconds));
    if (s < 60) return `~${s} с`;
    return `~${Math.floor(s / 60)} мин ${s % 60} с`;
}

/**
 * Перевод одной детали в воркере. Пока он идёт, каждые 250 мс обновляется
 * процент и оставшееся время. Процент растёт от `base` до `base + span`
 * и не доходит до конца, пока перевод не завершён.
 */
async function timedStep(
    bytes: Uint8Array,
    label: string,
    onStatus: ProgressCallback,
    base: number,
    span: number,
): Promise<Uint8Array> {
    const expected = Math.max(1500, bytes.byteLength / currentRate());
    const started = performance.now();
    const tick = () => {
        const elapsed = performance.now() - started;
        const fraction = Math.min(0.95, elapsed / expected);
        const eta = elapsed < expected ? `осталось ${formatEta((expected - elapsed) / 1000)}` : 'почти готово';
        onStatus(`${label} · ${eta}`, Math.max(1, Math.round(base + span * fraction)));
    };
    tick();
    const timer = setInterval(tick, 250);
    try {
        const out = await callWorker<ArrayBuffer>('step', bytes);
        remember(bytes.byteLength, performance.now() - started);
        return new Uint8Array(out);
    } finally {
        clearInterval(timer);
    }
}

/* -------------------------------------------------------------- открытие */

/** Возвращает байты STEP для файла .ipt (сборка .iam — через convertAssemblyParts). */
export async function convertInventorLocally(file: File, onStatus: ProgressCallback): Promise<Uint8Array> {
    onStatus('Чтение файла Inventor…', 1);
    const bytes = new Uint8Array(await file.arrayBuffer());
    return timedStep(bytes, 'Перевод в STEP', onStatus, 2, 96);
}

/** Переводит детали сборки по очереди; общий процент считается по всем деталям. */
export async function convertAssemblyParts(
    parts: { name: string; bytes: Uint8Array }[],
    onStatus: ProgressCallback,
): Promise<Map<string, Uint8Array>> {
    const result = new Map<string, Uint8Array>();
    const span = 100 / Math.max(1, parts.length);
    for (let index = 0; index < parts.length; index++) {
        const part = parts[index];
        const label = `Деталь ${index + 1} из ${parts.length}: ${part.name}`;
        const step = await timedStep(part.bytes, label, onStatus, index * span, span * 0.95);
        result.set(part.name, step);
    }
    return result;
}

/** Размещения деталей из сборки .iam (декодер работает в воркере). */
export async function readAssemblyPlan(file: File): Promise<AssemblyPlan> {
    const bytes = new Uint8Array(await file.arrayBuffer());
    let json: string;
    try {
        json = await callWorker<string>('placements', bytes);
    } catch (error) {
        if (error instanceof OpenError) throw error;
        throw new OpenError('Не удалось прочитать сборку', String(error));
    }
    return parseAssemblyPlan(JSON.parse(json));
}

/* ------------------------------------------------------------- разбор */

type Json = Record<string, unknown>;

function isObject(value: unknown): value is Json {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Имя файла из пути Windows или Unix, в единой (NFC) записи, без учёта регистра. */
export function fileKey(path: string): string {
    const base = path.split(/[\\/]/).pop() ?? path;
    return base.normalize('NFC').toLowerCase().trim();
}

function findPath(storage: unknown): string | null {
    if (!isObject(storage)) return null;
    if (typeof storage.path === 'string' && storage.path.trim()) return storage.path;
    for (const value of Object.values(storage)) {
        const found = findPath(value);
        if (found) return found;
    }
    return null;
}

/**
 * Матрица из размещения декодера. Ожидается 3×4 (как у cadmpeg, построчно)
 * либо плоский массив из 12 или 16 чисел.
 */
export function matrixFromTransform(transform: unknown): number[] | null {
    let rows: number[][] | null = null;
    const source = isObject(transform) && Array.isArray(transform.rows) ? transform.rows : transform;
    if (Array.isArray(source) && source.length === 3 && source.every((r) => Array.isArray(r))) {
        rows = source as number[][];
    } else if (Array.isArray(source) && (source.length === 12 || source.length === 16)) {
        const flat = source as number[];
        rows = [flat.slice(0, 4), flat.slice(4, 8), flat.slice(8, 12)];
    }
    if (!rows || rows.some((r) => r.length < 4 || r.slice(0, 4).some((v) => typeof v !== 'number'))) {
        return null;
    }
    const full = [rows[0].slice(0, 4), rows[1].slice(0, 4), rows[2].slice(0, 4), [0, 0, 0, 1]];
    // порядок столбцов для THREE.Matrix4.fromArray
    const out: number[] = [];
    for (let col = 0; col < 4; col++) for (let row = 0; row < 4; row++) out.push(full[row][col]);
    return out;
}

export function parseAssemblyPlan(json: unknown): AssemblyPlan {
    const warnings: string[] = [];
    const root = isObject(json) ? json : {};
    const occurrences = Array.isArray(root.occurrences) ? (root.occurrences as unknown[]) : [];
    const products = Array.isArray(root.products) ? (root.products as unknown[]) : [];

    const byId = new Map<string, Json>();
    for (const product of products) {
        if (isObject(product) && product.id !== undefined) byId.set(String(product.id), product);
    }

    const placements: AssemblyPlacement[] = [];
    const seen = new Set<string>();
    for (const occurrence of occurrences) {
        if (!isObject(occurrence)) continue;
        const occId = String(occurrence.id ?? '');
        if (occId && seen.has(occId)) continue;
        if (occId) seen.add(occId);
        const proto = byId.get(String(occurrence.prototype));
        const path = proto ? findPath(proto.storage) : null;
        if (!path) {
            warnings.push(`Вхождение без файла детали: ${String(proto?.label ?? proto?.source_name ?? occurrence.prototype)}`);
            continue;
        }
        if (fileKey(path).endsWith('.iam')) {
            warnings.push(`Вложенная сборка ${fileKey(path)} пока не разворачивается`);
            continue;
        }
        placements.push({ file: path.split(/[\\/]/).pop() ?? path, matrix: matrixFromTransform(occurrence.transform) });
    }
    if (!placements.length) {
        throw new OpenError('В сборке нет ссылок на детали', warnings.join('\n') || 'Декодер не нашёл размещений.');
    }
    return { placements, warnings };
}
