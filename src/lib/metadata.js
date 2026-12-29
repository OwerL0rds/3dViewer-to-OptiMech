/**
 * Метаданные файлов: разбор XMP (Photoshop, Adobe, TIFF), история сохранений,
 * и названия тегов TIFF. Все функции не бросают исключений на битых данных.
 */

/** Понятные названия самых частых полей XMP. Остальные показываются как есть. */
const XMP_LABELS = {
    'xmp:CreatorTool': 'Программа',
    'xmp:CreateDate': 'Создан',
    'xmp:ModifyDate': 'Изменён',
    'xmp:MetadataDate': 'Метаданные изменены',
    'xmp:Rating': 'Рейтинг',
    'xmp:Label': 'Метка',
    'xmpMM:DocumentID': 'ID документа',
    'xmpMM:InstanceID': 'ID текущей версии',
    'xmpMM:OriginalDocumentID': 'ID исходного документа',
    'xmpMM:DerivedFrom': 'Получен из (исходник)',
    'photoshop:ColorMode': 'Цветовой режим',
    'photoshop:ICCProfile': 'Профиль цвета',
    'photoshop:History': 'История (Photoshop)',
    'photoshop:DocumentAncestors': 'Предки документа',
    'photoshop:TextLayers': 'Текстовые слои',
    'tiff:Make': 'Производитель',
    'tiff:Model': 'Модель',
    'tiff:Orientation': 'Ориентация',
    'tiff:XResolution': 'Разрешение X',
    'tiff:YResolution': 'Разрешение Y',
    'tiff:ImageWidth': 'Ширина',
    'tiff:ImageLength': 'Высота',
    'tiff:Compression': 'Сжатие',
    'tiff:BitsPerSample': 'Бит на канал',
    'exif:DateTimeOriginal': 'Дата съёмки',
    'exif:Software': 'Программа (EXIF)',
    'dc:format': 'Формат',
    'dc:title': 'Заголовок',
    'dc:creator': 'Автор',
    'dc:description': 'Описание',
    'dc:rights': 'Права',
    'xmpRights:Marked': 'Защищён правами',
    'xmpRights:WebStatement': 'Страница прав',
};

const DECODE = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
function unescapeXml(s) {
    return s
        .replace(/&(amp|lt|gt|quot|apos);/g, (_, k) => DECODE[k])
        .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
        .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(parseInt(d, 10)));
}

/** Текст первого элемента rdf:li внутри блока (для dc:title и подобных Alt/Seq). */
function firstLi(block) {
    const m = /<rdf:li[^>]*>([\s\S]*?)<\/rdf:li>/.exec(block);
    return m ? unescapeXml(m[1].replace(/<[^>]+>/g, '').trim()) : null;
}

/** Разбор XMP: поля (ключ, значение) и история сохранений. */
export function parseXmp(text) {
    if (!text || typeof text !== 'string') return { fields: [], history: [] };
    const fields = new Map();
    const put = (key, value) => {
        if (!value || value.length > 400) return;
        if (!fields.has(key)) fields.set(key, value);
    };

    // История сохранений: stEvt-записи в xmpMM:History
    const history = [];
    const histMatch = /<xmpMM:History[\s\S]*?<\/xmpMM:History>/.exec(text);
    if (histMatch) {
        const items = histMatch[0].match(/<rdf:li[\s\S]*?\/>|<rdf:li[^>]*>[\s\S]*?<\/rdf:li>/g) || [];
        for (const item of items) {
            const get = (name) => {
                const attr = new RegExp(`stEvt:${name}="([^"]*)"`).exec(item);
                if (attr) return unescapeXml(attr[1]);
                const el = new RegExp(`<stEvt:${name}>([\\s\\S]*?)</stEvt:${name}>`).exec(item);
                return el ? unescapeXml(el[1].trim()) : null;
            };
            history.push({
                action: get('action'),
                when: get('when'),
                software: get('softwareAgent'),
                changed: get('changed'),
                instance: get('instanceID'),
                parameters: get('parameters'),
            });
        }
    }

    // Атрибуты вида xmp:CreatorTool="..."
    const attrRe = /\s([a-zA-Z][\w]*:[A-Za-z][\w.-]*)="([^"]*)"/g;
    let m;
    while ((m = attrRe.exec(text))) {
        const key = m[1];
        if (key.startsWith('xmlns') || key.startsWith('rdf:') || key.startsWith('stEvt:')) continue;
        put(key, unescapeXml(m[2]));
    }
    // Элементы вида <xmp:CreatorTool>...</xmp:CreatorTool>
    const elemRe = /<([a-zA-Z][\w]*:[A-Za-z][\w.-]*)>([\s\S]*?)<\/\1>/g;
    while ((m = elemRe.exec(text))) {
        const key = m[1];
        if (key.startsWith('rdf:') || key.startsWith('stEvt:') || key === 'xmpMM:History') continue;
        const inner = m[2];
        if (/<rdf:li/.test(inner)) {
            const v = firstLi(inner);
            if (v) put(key, v);
        } else if (!/</.test(inner)) {
            put(key, unescapeXml(inner.trim()));
        }
    }

    const ordered = [];
    for (const [key, value] of fields) {
        ordered.push({ key, label: XMP_LABELS[key] || key, value });
    }
    ordered.sort((a, b) => {
        const ai = Object.keys(XMP_LABELS).indexOf(a.key);
        const bi = Object.keys(XMP_LABELS).indexOf(b.key);
        if (ai >= 0 && bi >= 0) return ai - bi;
        if (ai >= 0) return -1;
        if (bi >= 0) return 1;
        return a.key.localeCompare(b.key);
    });
    return { fields: ordered, history };
}

/** Названия тегов TIFF, которые встречаются чаще всего. */
export const TIFF_TAG_NAMES = {
    254: 'Тип подфайла', 256: 'Ширина', 257: 'Высота', 258: 'Бит на канал', 259: 'Сжатие',
    262: 'Фотометрия', 266: 'Порядок заполнения', 270: 'Описание', 271: 'Производитель', 272: 'Модель',
    273: 'Смещения полос', 274: 'Ориентация', 277: 'Отсчётов на пиксель', 278: 'Строк в полосе',
    279: 'Размер полос', 282: 'Разрешение X', 283: 'Разрешение Y', 284: 'Порядок каналов',
    296: 'Единица разрешения', 305: 'Программа', 306: 'Дата', 315: 'Автор', 317: 'Предиктор',
    318: 'Белая точка', 320: 'Палитра', 322: 'Ширина плитки', 323: 'Высота плитки', 330: 'Вложенные IFD',
    338: 'Дополнительные каналы', 339: 'Формат отсчётов', 33432: 'Копирайт', 34377: 'Ресурсы Photoshop',
    34675: 'Профиль ICC', 37724: 'Данные слоёв Photoshop', 700: 'XMP', 33723: 'IPTC', 34665: 'EXIF (указатель)',
    34853: 'GPS (указатель)', 42112: 'GDAL-метаданные', 42113: 'GDAL NoData', 37510: 'Комментарий пользователя',
};

export const TIFF_COMPRESSION = {
    1: 'Без сжатия', 2: 'CCITT RLE', 3: 'CCITT Group 3', 4: 'CCITT Group 4', 5: 'LZW', 6: 'JPEG (старый)',
    7: 'JPEG', 8: 'Deflate (zlib)', 32773: 'PackBits', 32946: 'Deflate (старый)', 34712: 'JPEG 2000',
    50000: 'ZSTD', 50001: 'WebP',
};

export const TIFF_PHOTOMETRIC = {
    0: 'Белый-0 (градации)', 1: 'Чёрный-0 (градации)', 2: 'RGB', 3: 'Палитра', 4: 'Маска прозрачности',
    5: 'CMYK', 6: 'YCbCr', 8: 'CIE Lab',
};

/** Разбор блока ресурсов Photoshop (тег 34377 TIFF и ресурсы PSD): список ресурсов с именами. */
export function parseImageResources(bytes) {
    const out = [];
    if (!bytes || bytes.length < 12) return out;
    const str4 = (p) => String.fromCharCode(bytes[p], bytes[p + 1], bytes[p + 2], bytes[p + 3]);
    let p = 0;
    while (p + 12 <= bytes.length && str4(p) === '8BIM') {
        const id = (bytes[p + 4] << 8) | bytes[p + 5];
        const nameLen = bytes[p + 6];
        let q = p + 7 + nameLen;
        if ((1 + nameLen) % 2) q++;
        const size = ((bytes[q] << 24) | (bytes[q + 1] << 16) | (bytes[q + 2] << 8) | bytes[q + 3]) >>> 0;
        out.push({ id, size });
        p = q + 4 + size + (size % 2);
    }
    return out;
}

/** Описание профиля ICC из байтов (поле desc). */
export function iccDescriptionFromBytes(data) {
    if (!data || data.length < 132) return null;
    const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const tagCount = dv.getUint32(128);
    const s = (p, n) => String.fromCharCode(...data.subarray(p, p + n));
    for (let i = 0; i < tagCount && 132 + i * 12 + 12 <= data.length; i++) {
        const e = 132 + i * 12;
        if (s(e, 4) !== 'desc') continue;
        const off = dv.getUint32(e + 4);
        const type = s(off, 4);
        if (type === 'desc') {
            const n = dv.getUint32(off + 8);
            return s(off + 12, Math.max(0, n - 1));
        }
        if (type === 'mluc') {
            const len = dv.getUint32(off + 16);
            const start = dv.getUint32(off + 20);
            let text = '';
            for (let k = 0; k + 1 < len; k += 2) text += String.fromCharCode((data[off + start + k] << 8) | data[off + start + k + 1]);
            return text;
        }
    }
    return null;
}
