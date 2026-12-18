/** Общий контракт для всех просмотрщиков (2D, 3D, PDF, картинки). */

export type IconName =
    | 'fit'
    | 'zoom-in'
    | 'zoom-out'
    | 'wireframe'
    | 'edges'
    | 'grid'
    | 'axes'
    | 'iso'
    | 'front'
    | 'top'
    | 'right'
    | 'camera'
    | 'reset'
    | 'contrast'
    | 'points'
    | 'flat'
    | 'ruler'
    | 'snap';

export interface ToolButton {
    id: string;
    label: string;
    title?: string;
    icon?: IconName;
    /** кнопки одной группы визуально объединяются */
    group: string;
    active?: boolean;
    onClick(): void | Promise<void>;
}

export interface MetaItem {
    label: string;
    value: string;
    mono?: boolean;
}

export interface LayerItem {
    name: string;
    label: string;
    color: string;
    visible: boolean;
}

export interface PanelSection {
    title: string;
    items: MetaItem[];
    /** необязательная подпись-совет под таблицей */
    note?: string;
}

export interface ViewerHandle {
    /** Освободить WebGL-контекст, воркеры, объект-URL и DOM. */
    destroy(): void;
    /** Пересчитать размеры под контейнер. */
    resize(): void;
    /** Вписать содержимое в окно. */
    fit(): void;
    /** Снимок текущего вида в PNG (если поддерживается). */
    screenshot(): Promise<Blob | null>;
    toolbar(): ToolButton[];
    /** Секции для панели «Свойства». */
    panels(): PanelSection[];
    layers?(): LayerItem[];
    setLayerVisible?(name: string, visible: boolean): void;
    /** Координаты под курсором (для 2D-чертежей). */
    onCoords?(callback: (coords: { x: number; y: number } | null) => void): void;
    /** Короткая строка для статусбара. */
    statusText?(): string;
    /** Просмотрщик сообщает, что состояние изменилось (например, картинка догрузилась). */
    onUpdate?(callback: () => void): void;
}
