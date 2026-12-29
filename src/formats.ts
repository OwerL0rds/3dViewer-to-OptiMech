/**
 * Реестр форматов: что умеем открывать, чем и насколько полно.
 * Один источник истины для UI, фильтров файлового диалога и таблицы «Форматы».
 */

export type ViewerKind =
    | 'dxf' | 'dwg' | 'hpgl' | 'dxb' | 'dgn' | 'model' | 'step' | 'pdf' | 'image' | 'tiff' | 'psd' | 'dwfx' | 'emf' | 'ole' | 'inventor' | 'kompas' | 'unsupported';

export type FormatStatus = 'ok' | 'warn' | 'no';

export interface FormatSpec {
    ext: string;
    label: string;
    kind: ViewerKind;
    category: 'Чертежи' | '3D-модели' | 'Документы' | 'Прочее';
    /** Чем открывается внутри браузера */
    engine?: string;
    status: FormatStatus;
    /** Что делать, если формат «не очень» или не поддерживается */
    hint?: string;
}

export const FORMATS: FormatSpec[] = [
    // ---------------------------------------------------------- чертежи 2D
    {
        ext: 'dxf', label: 'AutoCAD DXF', kind: 'dxf', category: 'Чертежи',
        engine: 'dxf-viewer (three.js)', status: 'ok',
    },
    {
        ext: 'dwg', label: 'AutoCAD DWG', kind: 'dwg', category: 'Чертежи',
        engine: 'LibreDWG (WebAssembly) → DXF', status: 'warn',
        hint: 'DWG конвертируется в DXF прямо в браузере. Базовые чертежи (линии, блоки, размеры, слои, текст) открываются; 3D-тела, ACIS-объекты и внешние ссылки могут отображаться не полностью.',
    },
    {
        ext: 'dwf', label: 'Autodesk DWF', kind: 'unsupported', category: 'Чертежи', status: 'no',
        hint: 'DWF/DWFx — закрытый контейнер Autodesk. Откройте файл в Design Review / AutoCAD и сохраните как PDF или DXF.',
    },
    {
        ext: 'emf', label: 'Enhanced Metafile (EMF)', kind: 'emf', category: 'Чертежи',
        engine: 'векторы EMF → SVG (точная геометрия листа и надписи)', status: 'ok',
        hint: 'Экспорт листа из КОМПАС: Файл → Сохранить как → Enhanced Metafile (*.emf). Геометрия, размеры и надписи берутся из файла, без перевода.',
    },
    {
        ext: 'dwfx', label: 'Autodesk DWFx', kind: 'dwfx', category: 'Чертежи',
        engine: 'XPS → SVG (fflate)', status: 'warn',
        hint: 'Векторные страницы DWFx (XPS) открываются в браузере. Встроенные шрифты и растровые заливки могут отображаться неточно. Формат DWF (W2D/W3D) не поддерживается: сохраните из AutoCAD/Design Review как DWFx, PDF или DXF.',
    },
    {
        ext: 'dft', label: 'КОМПАС-3D чертёж (DFT)', kind: 'ole', category: 'Чертежи',
        engine: 'векторы КОМПАС → DXF', status: 'ok',
        hint: 'DFT КОМПАС-3D: контуры, окружности и дуги читаются, размеры (габариты, Ø, R) добавляются автоматически. Надписи и размеры, нарисованные в КОМПАС, не переносятся.',
    },
    {
        ext: 'dgn', label: 'MicroStation DGN', kind: 'dgn', category: 'Чертежи',
        engine: 'DGN → DXF (@rodeo.build/dgn)', status: 'warn',
        hint: 'V7 и V8 (до CONNECT): линии, полилинии, дуги, эллипсы, сплайны, тексты, точки, слои и цвета переводятся в DXF. Штриховка показана контурами без заливки. 3D-тела, растры и внешние ссылки не показываются.',
    },
    {
        ext: 'plt', label: 'HPGL / PLT', kind: 'hpgl', category: 'Чертежи',
        engine: 'HPGL → DXF', status: 'warn',
        hint: 'Векторные линии, полилинии и текст переводятся в DXF. Растровые заливки (FT/RF/PE) и часть команд HPGL/2 не поддерживаются.',
    },
    {
        ext: 'hpgl', label: 'HPGL', kind: 'hpgl', category: 'Чертежи',
        engine: 'HPGL → DXF', status: 'warn',
        hint: 'Векторные линии, полилинии и текст переводятся в DXF. Растровые заливки (FT/RF/PE) и часть команд HPGL/2 не поддерживаются.',
    },
    {
        ext: 'dxb', label: 'AutoCAD DXB', kind: 'dxb', category: 'Чертежи',
        engine: 'DXB → DXF', status: 'warn',
        hint: 'Переводится в DXF: линии, полилинии, окружности, дуги, точки, текст, трассы и блоки. Остальные объекты могут отсутствовать. Лучше сохранить исходник в DXF.',
    },
    {
        ext: 'slddrw', label: 'SolidWorks Drawing', kind: 'ole', category: 'Чертежи',
        engine: 'встроенное превью (OLE)', status: 'warn',
        hint: 'SLDDRW: только встроенное превью. Геометрия не читается. В SolidWorks: Файл → Сохранить как → DXF или PDF.',
    },

    // ------------------------------------------------------------ 3D-модели
    { ext: 'stl', label: 'STL (сетка)', kind: 'model', category: '3D-модели', engine: 'three.js STLLoader', status: 'ok' },
    { ext: 'obj', label: 'Wavefront OBJ', kind: 'model', category: '3D-модели', engine: 'three.js OBJLoader', status: 'ok' },
    { ext: 'ply', label: 'Stanford PLY', kind: 'model', category: '3D-модели', engine: 'three.js PLYLoader', status: 'ok' },
    { ext: 'gltf', label: 'glTF', kind: 'model', category: '3D-модели', engine: 'three.js GLTFLoader', status: 'ok' },
    { ext: 'glb', label: 'glTF Binary', kind: 'model', category: '3D-модели', engine: 'three.js GLTFLoader', status: 'ok' },
    { ext: 'fbx', label: 'Autodesk FBX', kind: 'model', category: '3D-модели', engine: 'three.js FBXLoader', status: 'ok' },
    { ext: '3mf', label: '3D Manufacturing (3MF)', kind: 'model', category: '3D-модели', engine: 'three.js 3MFLoader', status: 'ok' },
    { ext: 'dae', label: 'Collada', kind: 'model', category: '3D-модели', engine: 'three.js ColladaLoader', status: 'ok' },
    {
        ext: 'step', label: 'STEP (AP203/AP214)', kind: 'step', category: '3D-модели',
        engine: 'OpenCascade (WebAssembly)', status: 'ok',
    },
    { ext: 'stp', label: 'STEP (AP203/AP214)', kind: 'step', category: '3D-модели', engine: 'OpenCascade (WebAssembly)', status: 'ok' },
    { ext: 'iges', label: 'IGES', kind: 'step', category: '3D-модели', engine: 'OpenCascade (WebAssembly)', status: 'ok' },
    { ext: 'igs', label: 'IGES', kind: 'step', category: '3D-модели', engine: 'OpenCascade (WebAssembly)', status: 'ok' },
    { ext: 'brep', label: 'OpenCascade BREP', kind: 'step', category: '3D-модели', engine: 'OpenCascade (WebAssembly)', status: 'ok' },
    {
        ext: '3dm', label: 'Rhinoceros 3DM', kind: 'model', category: '3D-модели',
        engine: 'rhino3dm (WebAssembly)', status: 'ok',
        hint: 'Меши открываются напрямую. Поверхности и тела (NURBS) триангулируются в браузере: точность зависит от сетки, для точных данных используйте STEP.',
    },
    {
        ext: 'sldprt', label: 'SolidWorks Part', kind: 'ole', category: '3D-модели',
        engine: 'встроенное превью (OLE)', status: 'warn',
        hint: 'SLDPRT: только встроенное превью. Геометрия не читается. В SolidWorks: Сохранить как → STEP или STL.',
    },
    {
        ext: 'sldasm', label: 'SolidWorks Assembly', kind: 'ole', category: '3D-модели',
        engine: 'встроенное превью (OLE)', status: 'warn',
        hint: 'SLDASM: только встроенное превью. Геометрия не читается. В SolidWorks: Сохранить как → STEP или STL.',
    },
    {
        ext: 'ipt', label: 'Inventor Part', kind: 'inventor', category: '3D-модели',
        engine: 'cadmpeg (WebAssembly) → STEP → OpenCascade', status: 'ok',
        hint: 'Геометрия читается прямо в браузере (открытый декодер cadmpeg), файл никуда не отправляется. Часть деталей с нестандартными поверхностями может быть неполной.',
    },
    {
        ext: 'idw', label: 'Inventor Drawing', kind: 'ole', category: 'Чертежи',
        engine: 'встроенное превью (OLE)', status: 'warn',
        hint: 'IDW: показано встроенное превью листа (небольшая картинка). Геометрия листа не читается. В Inventor: Файл → Экспорт → PDF или DWG.',
    },
    {
        ext: 'cdw', label: 'КОМПАС-3D чертёж', kind: 'ole', category: 'Чертежи',
        engine: 'векторы КОМПАС → DXF (экспериментально)', status: 'warn',
        hint: 'КОМПАС-3D: показано встроенное превью (если есть). Для точного листа с геометрией и надписями: в КОМПАС откройте чертёж → Файл → Сохранить как → Enhanced Metafile (*.emf) и загрузите этот EMF.',
    },
    {
        ext: 'm3d', label: 'КОМПАС-3D модель', kind: 'kompas', category: '3D-модели',
        engine: 'читатель КОМПАС (открытый, портирован) → STL', status: 'ok',
        hint: 'Геометрия детали КОМПАС-3D читается в браузере. Файл никуда не отправляется.',
    },
    {
        ext: 'a3d', label: 'КОМПАС-3D сборка', kind: 'kompas', category: '3D-модели',
        engine: 'читатель КОМПАС → STL', status: 'ok',
        hint: 'Сборка собирается из деталей (.m3d), которые загружены вместе с ней. Если каких-то деталей нет, сайт покажет их список.',
    },
    {
        ext: 'iam', label: 'Inventor Assembly', kind: 'inventor', category: '3D-модели',
        engine: 'cadmpeg (WebAssembly) → STEP → OpenCascade', status: 'ok',
        hint: 'Геометрия читается прямо в браузере (открытый декодер cadmpeg), файл никуда не отправляется. Часть деталей с нестандартными поверхностями может быть неполной.',
    },
    {
        ext: 'catpart', label: 'CATIA Part', kind: 'ole', category: '3D-модели',
        engine: 'встроенное превью (OLE)', status: 'warn',
        hint: 'CATPART: только встроенное превью. Геометрия не читается. Экспорт в STEP (AP214).',
    },
    {
        ext: 'catproduct', label: 'CATIA Product', kind: 'ole', category: '3D-модели',
        engine: 'встроенное превью (OLE)', status: 'warn',
        hint: 'CATPRODUCT: только встроенное превью. Геометрия не читается. Экспорт в STEP (AP214).',
    },
    { ext: 'prt', label: 'Creo / NX Part', kind: 'unsupported', category: '3D-модели', status: 'no', hint: 'Экспорт в STEP или IGES.' },
    { ext: 'asm', label: 'Creo Assembly', kind: 'unsupported', category: '3D-модели', status: 'no', hint: 'Экспорт в STEP.' },
    {
        ext: 'skp', label: 'SketchUp', kind: 'model', category: '3D-модели',
        engine: 'openskp (MIT, чтение без SketchUp)', status: 'ok',
        hint: 'Файлы SketchUp 2017 и 2021+ (контейнер 2026). Геометрия, дерево компонентов и групп, слои, положение и атрибуты. Версии 2018–2020 не проверялись.',
    },
    {
        ext: 'ifc', label: 'IFC (BIM)', kind: 'model', category: '3D-модели',
        engine: 'web-ifc (WebAssembly)', status: 'ok',
        hint: 'Геометрия, структура этажей и свойства элементов (наборы свойств и количеств). Клик по элементу показывает его данные.',
    },
    { ext: '3ds', label: '3D Studio', kind: 'model', category: '3D-модели', engine: 'three.js TDSLoader', status: 'ok' },
    { ext: 'wrl', label: 'VRML 2.0', kind: 'model', category: '3D-модели', engine: 'three.js VRMLLoader', status: 'ok', hint: 'Поддерживается VRML 2.0 / VRML97 (текстовый). Старый VRML 1.0 может открыться частично.' },

    // ------------------------------------------------- документы и растры
    { ext: 'pdf', label: 'PDF', kind: 'pdf', category: 'Документы', engine: 'pdf.js', status: 'ok' },
    { ext: 'svg', label: 'SVG', kind: 'image', category: 'Документы', engine: 'браузер', status: 'ok' },
    { ext: 'png', label: 'PNG', kind: 'image', category: 'Документы', engine: 'браузер', status: 'ok' },
    { ext: 'jpg', label: 'JPEG', kind: 'image', category: 'Документы', engine: 'браузер', status: 'ok' },
    { ext: 'jpeg', label: 'JPEG', kind: 'image', category: 'Документы', engine: 'браузер', status: 'ok' },
    { ext: 'webp', label: 'WebP', kind: 'image', category: 'Документы', engine: 'браузер', status: 'ok' },
    { ext: 'gif', label: 'GIF', kind: 'image', category: 'Документы', engine: 'браузер', status: 'ok' },
    { ext: 'bmp', label: 'BMP', kind: 'image', category: 'Документы', engine: 'браузер', status: 'ok' },
    { ext: 'avif', label: 'AVIF', kind: 'image', category: 'Документы', engine: 'браузер', status: 'ok' },
    {
        ext: 'tif', label: 'TIFF', kind: 'tiff', category: 'Документы',
        engine: 'UTIF + слои и метаданные', status: 'ok',
    },
    {
        ext: 'tiff', label: 'TIFF', kind: 'tiff', category: 'Документы',
        engine: 'UTIF + слои и метаданные', status: 'ok',
    },
    {
        ext: 'psd', label: 'PSD', kind: 'psd', category: 'Документы',
        engine: 'JS: слои, режимы наложения, метаданные', status: 'ok',
    },
    {
        ext: 'psb', label: 'PSB', kind: 'psd', category: 'Документы',
        engine: 'JS: слои, режимы наложения, метаданные', status: 'ok',
    },
];

const BY_EXT = new Map<string, FormatSpec>(FORMATS.map((f) => [f.ext, f]));

export const SUPPORTED_EXTS: string[] = FORMATS.filter((f) => f.status !== 'no').map((f) => f.ext);

/** Значение атрибута accept для <input type=file> */
export const FILE_ACCEPT = SUPPORTED_EXTS.map((e) => `.${e}`).join(',');

/** ext по имени файла (нижний регистр, без точки) */
export function extOf(name: string): string {
    const clean = name.split(/[?#]/)[0];
    const i = clean.lastIndexOf('.');
    return i < 0 ? '' : clean.slice(i + 1).toLowerCase();
}

/** Спецификация формата по расширению (по умолчанию — «не поддерживается») */
export function formatOf(ext: string): FormatSpec {
    return (
        BY_EXT.get(ext) ?? {
            ext: ext || '?',
            label: ext ? `Формат .${ext}` : 'Без расширения',
            kind: 'unsupported',
            category: 'Прочее',
            status: 'no',
            hint: 'Формат не распознан. Если это чертёж — сохраните его в DXF или PDF, если модель — в STEP, STL или glTF.',
        }
    );
}

/**
 * Определение формата по содержимому — помогает, когда файл без расширения
 * или расширение не совпадает с реальным содержимым.
 */
export function sniffFormat(head: Uint8Array, name = ''): string | null {
    const ascii = (from: number, to: number) =>
        new TextDecoder('latin1').decode(head.subarray(from, Math.min(to, head.length)));

    const firstBytes = ascii(0, 16).replace(/^\uFEFF|^\u00EF\u00BB\u00BF/, '').trimStart();

    if (firstBytes.startsWith('AC10') || firstBytes.startsWith('AC9')) return 'dwg';
    if (firstBytes.startsWith('%PDF')) return 'pdf';
    if (firstBytes.startsWith('glTF')) return 'glb';
    if (firstBytes.startsWith('ISO-10303-21')) {
        const schema = ascii(0, 2048).toUpperCase();
        return schema.includes('IFC') ? 'ifc' : 'step';
    }
    // SketchUp: заголовок UTF-16LE «SketchUp Model» после BOM FF FE FF 0E
    if (head[0] === 0xff && head[1] === 0xfe && head[2] === 0xff && head[3] === 0x0e) {
        const utf16 = new TextDecoder('utf-16le').decode(head.subarray(4, Math.min(64, head.length)));
        if (utf16.startsWith('SketchUp Model')) return 'skp';
    }
    if (head[0] === 0x50 && head[1] === 0x4b) {
        // ZIP-контейнер: 3MF содержит 3D/3dmodel.model
        const chunk = ascii(0, Math.min(4096, head.length));
        return /3D\/3dmodel|_rels\/\.rels/.test(chunk) ? '3mf' : null;
    }
    if (firstBytes.startsWith('solid ') && /facet|endsolid/i.test(ascii(0, 512))) return 'stl';
    if (/^0\s*$|^\s*0\s*[\r\n]+\s*SECTION/i.test(ascii(0, 200)) || /^\s*999[\r\n]/.test(ascii(0, 200))) return 'dxf';
    if (firstBytes.startsWith('{') && /"asset"|"scenes"/.test(ascii(0, 512))) return 'gltf';
    if (firstBytes.startsWith('ply')) return 'ply';
    if (firstBytes.startsWith('#') && /collada/i.test(ascii(0, 200))) return 'dae';
    if (/^<svg|^<\?xml[^>]*>\s*<svg/i.test(ascii(0, 300))) return 'svg';
    if (head[0] === 0x89 && ascii(1, 4) === 'PNG') return 'png';
    if (head[0] === 0xff && head[1] === 0xd8) return 'jpg';
    if (firstBytes.startsWith('Kaydara FBX Binary')) return 'fbx';

    // расширение как последняя подсказка
    const ext = extOf(name);
    if (ext === 'dgn') return 'dgn';
    return ext || null;
}

/** $INSUNITS из DXF → человекочитаемые единицы */
export const INSUNITS: Record<number, { label: string; short: string; toMm: number }> = {
    0: { label: 'без единиц', short: '—', toMm: 1 },
    1: { label: 'дюймы', short: 'in', toMm: 25.4 },
    2: { label: 'футы', short: 'ft', toMm: 304.8 },
    4: { label: 'миллиметры', short: 'mm', toMm: 1 },
    5: { label: 'сантиметры', short: 'cm', toMm: 10 },
    6: { label: 'метры', short: 'm', toMm: 1000 },
    8: { label: 'микродюймы', short: 'µin', toMm: 0.0000254 },
    9: { label: 'милы', short: 'mil', toMm: 0.0254 },
    10: { label: 'ярды', short: 'yd', toMm: 914.4 },
    14: { label: 'дециметры', short: 'dm', toMm: 100 },
    15: { label: 'декаметры', short: 'dam', toMm: 10000 },
    16: { label: 'гектометры', short: 'hm', toMm: 100000 },
    17: { label: 'гигаметры', short: 'Gm', toMm: 1e12 },
};
