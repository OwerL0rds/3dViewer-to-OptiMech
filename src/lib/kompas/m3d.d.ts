// Типы для src/lib/kompas/m3d.js (читатель .m3d/.a3d, см. docs/permissions/kompas-viewer.md)
export interface KompasPart {
    positions: Float32Array;
    indices: Uint32Array;
    name?: string;
    size?: number[];
    volume?: number;
    area?: number;
}
export interface KompasModel {
    meta: Record<string, string>;
    parts: KompasPart[];
}
export interface KompasAssembly extends KompasModel {
    kind?: string;
    missing: string[];
}
export function parseM3D(arrayBuffer: ArrayBuffer): KompasModel;
export function loadAssembly(
    arrayBuffer: ArrayBuffer,
    resolve: (fileName: string) => Promise<ArrayBuffer | null>,
): Promise<KompasAssembly>;
/** Разбор сборки без геометрии: legacy = старый формат без ZIP (раскладка может быть неверной). */
export function parseAssembly(arrayBuffer: ArrayBuffer): { meta: Record<string, string>; components: unknown[]; legacy?: boolean };
