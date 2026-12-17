/** Мелкие утилиты, общие для всего приложения. */

export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 Б';
    const units = ['Б', 'КБ', 'МБ', 'ГБ'];
    const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
    const value = bytes / 1024 ** i;
    return `${value >= 10 || i === 0 ? Math.round(value) : value.toFixed(1)} ${units[i]}`;
}

export function formatNumber(value: number, digits = 0): string {
    return value.toLocaleString('ru-RU', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

/** Длина в мм → «1 234,5 мм» либо в метрах, если значение большое */
export function formatLength(mm: number): string {
    if (!Number.isFinite(mm)) return '—';
    if (Math.abs(mm) >= 10_000) return `${formatNumber(mm / 1000, 2)} м`;
    if (Math.abs(mm) >= 100) return `${formatNumber(mm, 0)} мм`;
    return `${formatNumber(mm, mm < 1 ? 3 : 2)} мм`;
}

export async function readHead(file: Blob, bytes = 2048): Promise<Uint8Array> {
    const slice = file.slice(0, Math.min(bytes, file.size));
    return new Uint8Array(await slice.arrayBuffer());
}

export function downloadBlob(blob: Blob, filename: string): void {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function baseName(name: string): string {
    return name.replace(/\.[^.]+$/, '') || name;
}

/** Ctrl/Cmd + клавиша */
export function isModKey(event: KeyboardEvent): boolean {
    return event.ctrlKey || event.metaKey;
}

export function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}
