export interface PsdLayerRecord {
    name: string;
    top: number;
    left: number;
    bottom: number;
    right: number;
    opacity: number;
    blend: string;
    visible: boolean;
    rgba: Uint8ClampedArray;
    w: number;
    h: number;
}
export interface PsdLayerSet {
    layers: PsdLayerRecord[];
    width: number;
    height: number;
}
export function readPsdLayers(bytes: Uint8Array | undefined | null, canvasW: number, canvasH: number): Promise<PsdLayerSet | null>;
export function compositeLayers(layers: PsdLayerRecord[], width: number, height: number, visibility: boolean[]): Uint8ClampedArray;
