export interface TessFace {
    positions: number[];
    indices: number[];
}
export function tessellateFace(rhino: unknown, face: unknown, res?: number): TessFace;
