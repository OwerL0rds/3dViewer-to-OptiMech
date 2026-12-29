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

type WorkerRequest = { id: number; op: 'step' | 'placements'; bytes: ArrayBuffer; moduleUrl: string };

// Адрес модуля приходит из основной страницы (см. ipt2step.ts): путь относительно воркера неверен
let modulePromise: Promise<Ipt2StepModule> | null = null;

function loadModule(url: string): Promise<Ipt2StepModule> {
    if (!modulePromise) {
        modulePromise = (async () => {
            const mod = (await import(/* @vite-ignore */ url)) as Ipt2StepModule;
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

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
    const { id, op, bytes, moduleUrl } = event.data;
    try {
        const mod = await loadModule(moduleUrl);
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
