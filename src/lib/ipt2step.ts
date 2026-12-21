/**
 * Локальный перевод Autodesk Inventor (.ipt / .iam) в STEP.
 *
 * Декодер (открытый cadmpeg, Apache-2.0) собран в WebAssembly и лежит в
 * public/vendor/ipt2step/. Файл читается прямо в этой вкладке браузера и
 * никуда не отправляется. Дальше STEP открывается обычным просмотрщиком OpenCascade.
 */
import { OpenError } from './openError';

type Ipt2StepModule = {
    default: (input?: unknown) => Promise<unknown>;
    ipt_to_step: (input: Uint8Array) => Uint8Array;
};

const VENDOR_BASE = import.meta.env.VITE_VENDOR_BASE ?? 'vendor/';
let modulePromise: Promise<Ipt2StepModule> | null = null;

function moduleUrl(): string {
    const relative = VENDOR_BASE ? `${VENDOR_BASE}ipt2step/ipt2step.js` : 'ipt2step.js';
    return new URL(`${import.meta.env.BASE_URL}${relative}`, location.href).href;
}

function loadModule(): Promise<Ipt2StepModule> {
    if (!modulePromise) {
        modulePromise = (async () => {
            const mod = (await import(/* @vite-ignore */ moduleUrl())) as Ipt2StepModule;
            await mod.default();
            return mod;
        })().catch((error) => {
            modulePromise = null;
            throw error;
        });
    }
    return modulePromise;
}

/** Возвращает байты STEP для файла .ipt или .iam. */
export async function convertInventorLocally(
    file: File,
    onStatus: (text: string) => void,
): Promise<Uint8Array> {
    onStatus('Загрузка декодера Inventor…');
    let mod: Ipt2StepModule;
    try {
        mod = await loadModule();
    } catch (error) {
        console.error(error);
        throw new OpenError(
            'Декодер Inventor не загрузился',
            'Не найден модуль ipt2step в public/vendor/ipt2step. Проверьте, что сборка прошла с шагом WebAssembly.',
        );
    }
    onStatus('Чтение файла Inventor…');
    const bytes = new Uint8Array(await file.arrayBuffer());
    onStatus('Перевод в STEP…');
    try {
        return mod.ipt_to_step(bytes);
    } catch (error) {
        const message = typeof error === 'string' ? error : (error as Error)?.message ?? String(error);
        throw new OpenError('Не удалось открыть файл Inventor', message);
    }
}
