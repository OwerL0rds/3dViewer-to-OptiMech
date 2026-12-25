/**
 * Ленивая загрузка WASM-модулей.
 *
 * Модули большие (7–8 МБ), поэтому они лежат статикой в /vendor и грузятся
 * только в момент первого открытия соответствующего формата:
 *   • LibreDWG  — чтение DWG и конвертация в DXF;
 *   • OpenCascade (occt-import-js) — STEP/IGES/BREP → триангулированная сетка.
 */

/**
 * Каталог со статикой: в обычной сборке `vendor/` (dist/vendor/...),
 * в «плоской» — пустая строка, все файлы лежат рядом с index.html.
 */
const VENDOR_BASE = import.meta.env.VITE_VENDOR_BASE ?? 'vendor/';

const asset = (path: string): string => {
    const relative = VENDOR_BASE ? `${VENDOR_BASE}${path}` : (path.split('/').pop() as string);
    return new URL(`${import.meta.env.BASE_URL}${relative}`, location.href).href;
};

/** Шрифты для текста на чертежах (DXF). DejaVu покрывает кириллицу. */
export const DXF_FONTS = [asset('fonts/DejaVuSans.ttf')];

/* ------------------------------------------------------------------ */
/*  LibreDWG                                                          */
/* ------------------------------------------------------------------ */

interface LibreDwgWasm {
    FS: {
        writeFile(path: string, data: Uint8Array): void;
        readFile(path: string): Uint8Array;
        unlink(path: string): void;
        analyzePath(path: string, object?: boolean): { exists: boolean };
    };
    dwg_write_dxf(input: string, output: string): number;
}

type CreateModule = (options?: Record<string, unknown>) => Promise<LibreDwgWasm>;

let libredwgPromise: Promise<LibreDwgWasm> | null = null;

export function loadLibreDwg(onStatus?: (text: string) => void): Promise<LibreDwgWasm> {
    if (!libredwgPromise) {
        onStatus?.('Загрузка модуля LibreDWG (≈8 МБ)…');
        libredwgPromise = (async () => {
            const url = asset('libredwg/libredwg-web.js');
            const mod = (await import(/* @vite-ignore */ url)) as { default: CreateModule };
            const wasm = await mod.default({
                locateFile: (file: string) => asset(`libredwg/${file}`),
                print: () => undefined,
                printErr: () => undefined,
            });
            return wasm;
        })().catch((error: unknown) => {
            libredwgPromise = null;
            throw error;
        });
    }
    return libredwgPromise;
}

let dwgQueue: Promise<unknown> = Promise.resolve();
let dwgSeq = 0;

/**
 * DWG → DXF. Модуль один на страницу, поэтому конвертации выполняются
 * в очереди и с уникальными именами файлов в виртуальной ФС.
 */
export function dwgToDxf(data: ArrayBuffer, onStatus?: (text: string) => void): Promise<Uint8Array> {
    const run = async (): Promise<Uint8Array> => {
        const wasm = await loadLibreDwg(onStatus);
        onStatus?.('Конвертация DWG → DXF…');
        const id = ++dwgSeq;
        const input = `in-${id}.dwg`;
        const output = `out-${id}.dxf`;
        const cleanup = () => {
            for (const path of [input, output]) {
                try {
                    if (wasm.FS.analyzePath(path, false).exists) wasm.FS.unlink(path);
                } catch {
                    /* ignore */
                }
            }
        };
        try {
            wasm.FS.writeFile(input, new Uint8Array(data));
            const code = wasm.dwg_write_dxf(input, output);
            if (code !== 0) {
                throw new Error(`LibreDWG не смог разобрать файл (код ${code})`);
            }
            const dxf = wasm.FS.readFile(output);
            if (!dxf || dxf.length < 64) throw new Error('LibreDWG вернул пустой DXF');
            return dxf;
        } finally {
            cleanup();
        }
    };

    const task = dwgQueue.then(run, run);
    dwgQueue = task.catch(() => undefined);
    return task;
}

/* ------------------------------------------------------------------ */
/*  OpenCascade                                                       */
/* ------------------------------------------------------------------ */

export interface OcctMesh {
    name?: string;
    attributes: {
        position: { array: Float32Array | number[] };
        normal?: { array: Float32Array | number[] };
    };
    index: { array: Uint32Array | number[] };
    color?: number[];
    brep_faces?: unknown[];
}

export interface OcctResult {
    success: boolean;
    meshes: OcctMesh[];
}

export interface OcctModule {
    ReadStepFile(data: Uint8Array, params: unknown): OcctResult;
    ReadIgesFile(data: Uint8Array, params: unknown): OcctResult;
    ReadBrepFile(data: Uint8Array, params: unknown): OcctResult;
}

let occtPromise: Promise<OcctModule> | null = null;

export function loadOcct(onStatus?: (text: string) => void): Promise<OcctModule> {
    if (!occtPromise) {
        onStatus?.('Загрузка модуля OpenCascade (≈8 МБ)…');
        occtPromise = new Promise<OcctModule>((resolve, reject) => {
            const script = document.createElement('script');
            script.src = asset('occt/occt-import-js.js');
            script.async = true;
            script.onload = () => {
                const factory = (window as unknown as { occtimportjs?: (opts: unknown) => Promise<OcctModule> })
                    .occtimportjs;
                if (!factory) {
                    reject(new Error('OCCT: фабрика модуля не найдена'));
                    return;
                }
                factory({
                    locateFile: (file: string) => asset(`occt/${file}`),
                    print: () => undefined,
                    printErr: () => undefined,
                })
                    .then(resolve)
                    .catch(reject);
            };
            script.onerror = () => reject(new Error('Не удалось загрузить OpenCascade (occt-import-js.js)'));
            document.head.appendChild(script);
        }).catch((error: unknown) => {
            occtPromise = null;
            throw error;
        });
    }
    return occtPromise;
}

/* ------------------------------------------------------------------ */
/*  rhino3dm (Rhinoceros 3DM)                                         */
/* ------------------------------------------------------------------ */

export interface RhinoModule {
    File3dm: { fromByteArray(bytes: Uint8Array): RhinoDoc | null };
    MeshType: { Default: number; Render: number; Analysis: number; Preview: number; Any: number };
    Brep: { createFromSurface(surface: unknown): unknown };
}

export interface RhinoDoc {
    objects: { count: number; [Symbol.iterator](): Iterator<{ geometry: RhinoGeometry }> };
    delete?(): void;
}

export interface RhinoMesh {
    vertices: { toFloatArray(): number[] };
    faces: { toIntArray(asTriangles: boolean): number[] };
    delete?(): void;
}

export interface RhinoGeometry {
    vertices?: unknown;
    faces?: unknown;
    getMesh?(meshType: number): RhinoMesh | null;
}

let rhinoPromise: Promise<RhinoModule> | null = null;

export function loadRhino(onStatus?: (text: string) => void): Promise<RhinoModule> {
    if (!rhinoPromise) {
        onStatus?.('Загрузка модуля rhino3dm (≈4 МБ)…');
        rhinoPromise = (async () => {
            const mod = (await import('rhino3dm')) as unknown as {
                default: (options?: Record<string, unknown>) => Promise<RhinoModule>;
            };
            return mod.default({ locateFile: (file: string) => asset(`rhino3dm/${file}`) });
        })().catch((error: unknown) => {
            rhinoPromise = null;
            throw error;
        });
    }
    return rhinoPromise;
}

/* ------------------------------------------------------------------ */
/*  web-ifc (IFC / BIM)                                               */
/* ------------------------------------------------------------------ */

let ifcPromise: Promise<import('web-ifc').IfcAPI> | null = null;

export function loadWebIfc(onStatus?: (text: string) => void): Promise<import('web-ifc').IfcAPI> {
    if (!ifcPromise) {
        onStatus?.('Загрузка модуля web-ifc (≈2 МБ)…');
        ifcPromise = (async () => {
            const WebIFC = await import('web-ifc');
            const api = new WebIFC.IfcAPI();
            // Однопоточная сборка: не требует cross-origin isolation (на GitHub Pages его нет)
            await api.Init((file: string) => asset(`web-ifc/${file}`), true);
            return api;
        })().catch((error: unknown) => {
            ifcPromise = null;
            throw error;
        });
    }
    return ifcPromise;
}
