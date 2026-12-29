/**
 * Сведения об IFC-модели поверх web-ifc: пространственная структура (проект, участок, здание, этажи),
 * элементы с именами и GlobalId, наборы свойств (Psets) и наборы количеств (Qto).
 * Работает с уже открытой моделью (modelId). Все функции терпимы к неполным данным.
 */

/** Значение атрибута: литерал вида {value, type, name} → value; ссылка {value:id, type:5} → id. */
function unwrap(v) {
    if (v === null || v === undefined) return null;
    if (typeof v === 'object' && 'value' in v) return v.value;
    return v;
}

/** Список ссылок (или одна ссылка) → массив expressID. */
function refsOf(v) {
    if (v === null || v === undefined) return [];
    const list = Array.isArray(v) ? v : [v];
    const out = [];
    for (const item of list) {
        if (item && typeof item === 'object' && typeof item.value === 'number' && item.type === 5) out.push(item.value);
    }
    return out;
}

function refOf(v) {
    const r = refsOf(v);
    return r.length ? r[0] : null;
}

/** Текст значения свойства: число, строка, логическое, список. */
function valueText(v) {
    const raw = unwrap(v);
    if (raw === null || raw === undefined) return '—';
    if (Array.isArray(raw)) return raw.map(valueText).join(', ');
    if (typeof raw === 'number') return Number.isInteger(raw) ? String(raw) : raw.toPrecision(6).replace(/\.?0+$/, '');
    if (typeof raw === 'boolean') return raw ? 'Да' : 'Нет';
    return String(raw);
}

/** Составные имена классов IFC, которые нельзя восстановить по регистру автоматически. */
const TYPE_CASE = {
    WALLSTANDARDCASE: 'WallStandardCase', FURNISHINGELEMENT: 'FurnishingElement', BUILDINGSTOREY: 'BuildingStorey',
    BUILDINGELEMENTPROXY: 'BuildingElementProxy', DISTRIBUTIONELEMENT: 'DistributionElement', SLABSTANDARDCASE: 'SlabStandardCase',
    COLUMNSTANDARDCASE: 'ColumnStandardCase', BEAMSTANDARDCASE: 'BeamStandardCase', DOORSTANDARDCASE: 'DoorStandardCase',
    WINDOWSTANDARDCASE: 'WindowStandardCase', STAIRFLIGHT: 'StairFlight', FLOWSEGMENT: 'FlowSegment', FLOWTERMINAL: 'FlowTerminal',
    FLOWCONTROLLER: 'FlowController', SPATIALSTRUCTUREELEMENT: 'SpatialStructureElement', ELEMENTQUANTITY: 'ElementQuantity',
    PROPERTYSET: 'PropertySet', PROJECT: 'Project', SPATIALZONE: 'SpatialZone',
};

/** Имя типа IFC в читаемом виде: IFCWALLSTANDARDCASE → IfcWallStandardCase. */
export function prettyType(name) {
    if (!name) return '?';
    const upper = String(name).toUpperCase();
    if (!upper.startsWith('IFC')) return name;
    const rest = upper.slice(3);
    if (TYPE_CASE[rest]) return 'Ifc' + TYPE_CASE[rest];
    return 'Ifc' + rest.charAt(0) + rest.slice(1).toLowerCase();
}

/**
 * Разбор структуры и свойств открытой модели. extraIds — дополнительные элементы (например, с геометрией).
 * Возвращает:
 * {
 *   project: { id, name } | null,
 *   spatial: [{ id, type, name, elevation, children: [...] }]  — дерево Проект → Участок → Здание → Этаж,
 *   storeys: [{ id, name, elevation, elements: number }],
 *   elements: Map<expressID, { id, type, name, globalId, storeyId, storey, psets: [{ name, kind, props: [{name, value}] }] }>,
 *   typeCounts: Map<string, number>,
 *   stats: { elements, psets, withStorey }
 * }
 */
export function readIfcInfo(api, modelId, IFC, extraIds = []) {
    const lineOf = (id) => {
        try {
            return api.GetLine(modelId, id, false);
        } catch {
            return null;
        }
    };
    const idsOf = (typeCode) => {
        try {
            const vec = api.GetLineIDsWithType(modelId, typeCode);
            const out = [];
            for (let i = 0; i < vec.size(); i++) out.push(vec.get(i));
            return out;
        } catch {
            return [];
        }
    };
    const typeOf = (line) => (line ? api.GetNameFromTypeCode(line.type) : '');

    // Связи агрегации: часть → целое (проект→участок→здание→этаж)
    const childrenOf = new Map(); // parent -> [child]
    for (const relId of idsOf(IFC.IFCRELAGGREGATES)) {
        const rel = lineOf(relId);
        if (!rel) continue;
        const parent = refOf(rel.RelatingObject);
        if (parent === null) continue;
        const list = childrenOf.get(parent) ?? [];
        list.push(...refsOf(rel.RelatedObjects));
        childrenOf.set(parent, list);
    }

    // Элемент → этаж (IfcRelContainedInSpatialStructure)
    const storeyOf = new Map();
    for (const relId of idsOf(IFC.IFCRELCONTAINEDINSPATIALSTRUCTURE)) {
        const rel = lineOf(relId);
        if (!rel) continue;
        const structure = refOf(rel.RelatingStructure);
        for (const el of refsOf(rel.RelatedElements)) storeyOf.set(el, structure);
    }

    // Наборы свойств и количеств
    const psetsOf = new Map(); // element -> [pset]
    const psetCache = new Map();
    const readPset = (defId) => {
        if (psetCache.has(defId)) return psetCache.get(defId);
        const def = lineOf(defId);
        let result = null;
        if (def) {
            const typeName = typeOf(def).toUpperCase();
            if (typeName === 'IFCPROPERTYSET') {
                result = {
                    name: unwrap(def.Name) || 'Набор свойств',
                    kind: 'property',
                    props: refsOf(def.HasProperties).map((pid) => {
                        const p = lineOf(pid);
                        if (!p) return null;
                        return { name: unwrap(p.Name) || '—', value: valueText(p.NominalValue) };
                    }).filter(Boolean),
                };
            } else if (typeName === 'IFCELEMENTQUANTITY') {
                result = {
                    name: unwrap(def.Name) || 'Количества',
                    kind: 'quantity',
                    props: refsOf(def.Quantities).map((qid) => {
                        const q = lineOf(qid);
                        if (!q) return null;
                        const field = ['LengthValue', 'AreaValue', 'VolumeValue', 'CountValue', 'WeightValue', 'TimeValue']
                            .find((f) => q[f] !== undefined && q[f] !== null);
                        return { name: unwrap(q.Name) || '—', value: field ? valueText(q[field]) : '—' };
                    }).filter(Boolean),
                };
            }
        }
        psetCache.set(defId, result);
        return result;
    };
    for (const relId of idsOf(IFC.IFCRELDEFINESBYPROPERTIES)) {
        const rel = lineOf(relId);
        if (!rel) continue;
        const pset = readPset(refOf(rel.RelatingPropertyDefinition));
        if (!pset) continue;
        for (const el of refsOf(rel.RelatedObjects)) {
            const list = psetsOf.get(el) ?? [];
            list.push(pset);
            psetsOf.set(el, list);
        }
    }

    // Пространственная структура
    const storeyCounts = new Map();
    for (const st of storeyOf.values()) storeyCounts.set(st, (storeyCounts.get(st) ?? 0) + 1);

    const elements = new Map();
    const typeCounts = new Map();
    const buildNode = (id) => {
        const line = lineOf(id);
        if (!line) return null;
        const type = typeOf(line);
        const node = {
            id,
            type: prettyType(type),
            name: unwrap(line.Name) || '',
            elevation: unwrap(line.Elevation),
            children: [],
            elements: storeyCounts.get(id) ?? 0,
        };
        for (const child of childrenOf.get(id) ?? []) {
            const c = buildNode(child);
            if (c) node.children.push(c);
        }
        return node;
    };

    const projectIds = idsOf(IFC.IFCPROJECT);
    const spatial = [];
    for (const pid of projectIds) {
        const node = buildNode(pid);
        if (node) spatial.push(node);
    }
    const storeys = [];
    const walk = (nodes) => {
        for (const n of nodes) {
            if (n.type === prettyType('IFCBUILDINGSTOREY')) storeys.push({ id: n.id, name: n.name, elevation: n.elevation, elements: n.elements });
            walk(n.children);
        }
    };
    walk(spatial);
    const storeyName = new Map(storeys.map((s) => [s.id, s.name || `Этаж ${s.id}`]));

    // Все элементы с геометрией-признаком: IfcProduct с GlobalId. Берём все, у кого есть этаж или наборы свойств.
    const candidates = new Set([...storeyOf.keys(), ...psetsOf.keys(), ...extraIds]);
    let psetTotal = 0;
    for (const id of candidates) {
        const line = lineOf(id);
        if (!line) continue;
        const type = typeOf(line);
        const pretty = prettyType(type);
        const psets = psetsOf.get(id) ?? [];
        psetTotal += psets.length;
        const storeyId = storeyOf.get(id) ?? null;
        elements.set(id, {
            id,
            type: pretty,
            name: unwrap(line.Name) || '',
            globalId: unwrap(line.GlobalId) || '',
            storeyId,
            storey: storeyId !== null ? storeyName.get(storeyId) ?? '' : '',
            psets,
        });
        typeCounts.set(pretty, (typeCounts.get(pretty) ?? 0) + 1);
    }

    const projectLine = projectIds.length ? lineOf(projectIds[0]) : null;
    return {
        project: projectLine ? { id: projectIds[0], name: unwrap(projectLine.Name) || '' } : null,
        spatial,
        storeys,
        elements,
        typeCounts,
        stats: { elements: elements.size, psets: psetTotal, withStorey: [...elements.values()].filter((e) => e.storeyId !== null).length },
    };
}
