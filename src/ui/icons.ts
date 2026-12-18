import type { IconName } from '../viewers/types';

/** Компактный набор иконок (inline SVG, без внешних файлов). */
const PATHS: Record<IconName, string> = {
    fit: '<path d="M4 9V5a1 1 0 011-1h4M20 9V5a1 1 0 00-1-1h-4M4 15v4a1 1 0 001 1h4M20 15v4a1 1 0 01-1 1h-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    'zoom-in': '<circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15.5 15.5L21 21M10.5 7.5v6M7.5 10.5h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    'zoom-out': '<circle cx="10.5" cy="10.5" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M15.5 15.5L21 21M7.5 10.5h6" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
    wireframe: '<path d="M12 3l8 4.5v9L12 21l-8-4.5v-9L12 3zM4 7.5l8 4.5 8-4.5M12 12v9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>',
    edges: '<path d="M4 6h10l6 5-6 7H4V6z" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/><path d="M4 6l6 5-6 7M10 11h10" fill="none" stroke="currentColor" stroke-width="1.2" opacity=".7"/>',
    grid: '<path d="M3 9h18M3 15h18M9 3v18M15 3v18" stroke="currentColor" stroke-width="1.5"/><rect x="3" y="3" width="18" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="1.5" opacity=".6"/>',
    axes: '<path d="M6 18V6M6 18h12" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M6 18l-2-3M6 18l3-2" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" opacity=".8"/>',
    iso: '<path d="M12 4l7 4v8l-7 4-7-4V8l7-4z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5 8l7 4 7-4M12 12v8" stroke="currentColor" stroke-width="1.4" opacity=".75"/>',
    front: '<rect x="5" y="5" width="14" height="14" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M5 12h14" stroke="currentColor" stroke-width="1.2" opacity=".5" stroke-dasharray="2 2"/>',
    top: '<path d="M4 9l8-4 8 4-8 4-8-4z" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 13v6" stroke="currentColor" stroke-width="1.5" opacity=".6"/>',
    right: '<rect x="7" y="5" width="10" height="14" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 5v14" stroke="currentColor" stroke-width="1.2" opacity=".5" stroke-dasharray="2 2"/>',
    camera: '<rect x="3" y="7" width="18" height="13" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="13.5" r="3.4" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M8.5 7l1.2-2h4.6l1.2 2" fill="none" stroke="currentColor" stroke-width="1.5"/>',
    reset: '<path d="M4 12a8 8 0 10.9-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/><path d="M4 4v5h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
    contrast: '<circle cx="12" cy="12" r="8" fill="none" stroke="currentColor" stroke-width="1.7"/><path d="M12 4a8 8 0 010 16z" fill="currentColor"/>',
    points: '<circle cx="6" cy="8" r="1.6" fill="currentColor"/><circle cx="12" cy="6" r="1.6" fill="currentColor"/><circle cx="17" cy="10" r="1.6" fill="currentColor"/><circle cx="9" cy="14" r="1.6" fill="currentColor"/><circle cx="15" cy="17" r="1.6" fill="currentColor"/>',
    flat: '<path d="M4 16l8 4 8-4-8-4-8 4z" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M4 11l8 4 8-4" fill="none" stroke="currentColor" stroke-width="1.4" opacity=".6"/>',
    ruler: '<path d=\"M3 17L17 3l4 4L7 21z\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.6\" stroke-linejoin=\"round\"/><path d=\"M7 13l2 2M10 10l2 2M13 7l2 2M16 4l2 2\" stroke=\"currentColor\" stroke-width=\"1.4\"/>',
    snap: '<path d=\"M12 3v4M12 17v4M3 12h4M17 12h4\" stroke=\"currentColor\" stroke-width=\"1.7\" stroke-linecap=\"round\"/><rect x=\"8.5\" y=\"8.5\" width=\"7\" height=\"7\" fill=\"none\" stroke=\"currentColor\" stroke-width=\"1.7\"/>',
};

export function icon(name: IconName | undefined): string {
    if (!name) return '';
    return `<svg viewBox="0 0 24 24" aria-hidden="true">${PATHS[name] ?? ''}</svg>`;
}
