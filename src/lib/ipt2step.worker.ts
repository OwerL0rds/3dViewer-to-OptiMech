/// <reference lib="webworker" />
/**
 * Перевод Inventor в отдельном потоке: WebAssembly не блокирует страницу,
 * поэтому индикатор прогресса и оценка времени продолжают обновляться.
 */

type Ipt2StepModule = {
    default: (input?: unknown) => Promise<unknown>;
    ipt_to_step: (input: Uint8Array) => Uint8Array;
    inventor_placements: (input: Uint8Array) => string;
};

type Request = { id: number; op: 'step' | 'placements'; bytes: ArrayBuffer };

const VENDOR_BASE = import.meta.env.VITE_VENDOR_BASE ?? 'vendor/';
let modulePromise: Promise<Ipt2StepModule> | null = null;

function moduleUrl(): string {
    const relative = VENDOR_BASE ? `${VENDOR_BASE}ipt2step/ipt2step.js` : 'ipt2step.js';
    return new URL(`${import.meta.env.BASE_URL}${relative}`, self.location.href).href;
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

function errorText(error: unknown): string {
    if (typeof error === 'string') return error;
    return (error as Error)?.message ?? String(error);
}

self.onmessage = async (event: MessageEvent<Request>) => {
    const { id, op, bytes } = event.data;
    try {
        const mod = await loadModule();
        const input = new Uint8Array(bytes);
        if (op === 'placements') {
            self.postMessage({ id, ok: true, data: mod.inventor_placements(input) });
            return;
        }
        const out = mod.ipt_to_step(input);
        // копия в собственный буфер, чтобы передать его без копирования
        const copy = out.slice().buffer;
        self.postMessage({ id, ok: true, data: copy }, [copy]);
    } catch (error) {
        console.error(error);
        self.postMessage({ id, ok: false, error: errorText(error) });
    }
};
