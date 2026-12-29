export interface PsdChannelBlock {
    name: string;
    blend: string;
    opacity: number;
    visible: boolean;
    clipping: boolean;
    hasMask: boolean;
    kind: 'pixel' | 'group' | 'text';
    smart: boolean;
    effects: boolean;
    divider: number;
    depth: number;
    parent: number;
    top: number;
    left: number;
    bottom: number;
    right: number;
    w: number;
    h: number;
    rgba: Uint8ClampedArray | null;
}
export interface PsdResource {
    id: number;
    name: string;
    size: number;
}
export interface PsdDocument {
    psb: boolean;
    version: number;
    width: number;
    height: number;
    channels: number;
    depth: number;
    colorMode: number;
    colorModeName: string;
    supported: boolean;
    resources: PsdResource[];
    icc: { size: number; description: string | null } | null;
    resolution: { hDpi: number; vDpi: number } | null;
    xmpText: string | null;
    layers: PsdChannelBlock[];
    composite: Uint8ClampedArray | null;
    compositeCompression: number | null;
    compositeError: string | null;
}
export function readPsd(bytes: Uint8Array): Promise<PsdDocument>;
