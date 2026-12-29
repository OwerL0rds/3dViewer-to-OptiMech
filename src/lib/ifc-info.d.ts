export interface IfcProp {
    name: string;
    value: string;
}
export interface IfcPset {
    name: string;
    kind: 'property' | 'quantity';
    props: IfcProp[];
}
export interface IfcElementInfo {
    id: number;
    type: string;
    name: string;
    globalId: string;
    storeyId: number | null;
    storey: string;
    psets: IfcPset[];
}
export interface IfcSpatialNode {
    id: number;
    type: string;
    name: string;
    elevation: unknown;
    children: IfcSpatialNode[];
    elements: number;
}
export interface IfcInfo {
    project: { id: number; name: string } | null;
    spatial: IfcSpatialNode[];
    storeys: { id: number; name: string; elevation: unknown; elements: number }[];
    elements: Map<number, IfcElementInfo>;
    typeCounts: Map<string, number>;
    stats: { elements: number; psets: number; withStorey: number };
}
export function prettyType(name: string): string;
export function readIfcInfo(api: unknown, modelId: number, IFC: Record<string, number>, extraIds?: number[]): IfcInfo;
