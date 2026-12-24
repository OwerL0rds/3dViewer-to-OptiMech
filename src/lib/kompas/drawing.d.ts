// Типы для читателя чертежей КОМПАС (drawing.js, symbols.js, sheet-template.js).
export type KompasEntity =
    | { t: 'line'; x1: number; y1: number; x2: number; y2: number; st?: number }
    | { t: 'ellipse'; cx: number; cy: number; ux: number; uy: number; vx: number; vy: number; a: number; b: number; t0: number; t1: number }
    | { t: 'text'; x: number; y: number; ux: number; uy: number; h: number; text: string };

export interface KompasDrawing {
    meta: Record<string, unknown>;
    entities: KompasEntity[];
    bbox: { min: [number, number]; max: [number, number] } | null;
    stats: Record<string, unknown>;
}

export function parseDrawing(arrayBuffer: ArrayBuffer): KompasDrawing;
