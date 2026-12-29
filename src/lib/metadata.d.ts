export interface XmpField {
    key: string;
    label: string;
    value: string;
}
export interface XmpHistoryItem {
    action: string | null;
    when: string | null;
    software: string | null;
    changed: string | null;
    instance: string | null;
    parameters: string | null;
}
export function parseXmp(text: string | null | undefined): { fields: XmpField[]; history: XmpHistoryItem[] };
export const TIFF_TAG_NAMES: Record<number, string>;
export const TIFF_COMPRESSION: Record<number, string>;
export const TIFF_PHOTOMETRIC: Record<number, string>;
export function parseImageResources(bytes: Uint8Array): { id: number; size: number }[];
export function iccDescriptionFromBytes(data: Uint8Array): string | null;
