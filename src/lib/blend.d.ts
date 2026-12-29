export const BLEND_LABELS: Record<string, string>;
export function blendLabel(key: string): string;
export interface StackLayer {
    rgba: Uint8ClampedArray;
    w: number;
    h: number;
    top: number;
    left: number;
    opacity: number;
    blend: string;
}
export function compositeStack(layers: StackLayer[], width: number, height: number): Uint8ClampedArray;
export function compareRgba(a: Uint8ClampedArray, b: Uint8ClampedArray): { mean: number; max: number; badPercent: number };
