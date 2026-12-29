/**
 * Просмотр 3D: сеточные форматы (STL, OBJ, PLY, glTF/GLB, FBX, 3MF, Collada)
 * и «тяжёлые» CAD-форматы через OpenCascade (STEP, IGES, BREP).
 */
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { loadOcct, loadRhino, loadWebIfc } from '../lib/wasm';
import { readIfcInfo, type IfcInfo, type IfcElementInfo } from '../lib/ifc-info';
import { downloadBlob, formatLength, formatNumber } from '../lib/utils';
import { tessellateFace } from '../lib/rhino-tess.js';
import type { MetaItem, PanelSection, ToolButton, ViewerHandle } from './types';

export interface AssemblyPartInput {
    /** Имя детали из сборки. */
    name: string;
    /** STEP-файл детали (в собственных координатах). */
    data: ArrayBuffer;
    /** Положение детали в сборке: 4×4 по столбцам; null — без смещения. */
    matrix: number[] | null;
}

export interface ModelOpenOptions {
    data: ArrayBuffer;
    ext: string;
    fileName: string;
    onStatus(text: string, progress?: number): void;
    /** Для сборки: набор деталей с положением (ext === 'assembly'). */
    parts?: AssemblyPartInput[];
}

const DEFAULT_MODEL_COLOR = 0xaebccb;

export class Model3DViewer implements ViewerHandle {
    /* линейка: две точки на модели, расстояние в единицах модели */
    private rulerOn = false;
    private rulerPoints: THREE.Vector3[] = [];
    private rulerGroup = new THREE.Group();
    private rulerText = '';
    private rulerDown: { x: number; y: number } | null = null;
    private rulerRaycaster = new THREE.Raycaster();
    private rulerUnit = 'ед.';
    private container: HTMLElement;
    private renderer: THREE.WebGLRenderer;
    private scene: THREE.Scene;
    private camera: THREE.PerspectiveCamera;
    private controls: OrbitControls;
    private root = new THREE.Group();
    private edgesGroup: THREE.Group | null = null;
    private grid: THREE.GridHelper;
    private axes: THREE.AxesHelper;
    private observer: ResizeObserver;
    private disposables: (THREE.BufferGeometry | THREE.Material)[] = [];
    private baseMaterial: THREE.MeshStandardMaterial;
    private edgeMaterial: THREE.LineBasicMaterial;

    private wireframe = false;
    private edgesEnabled = false;
    private gridEnabled = true;
    private axesEnabled = true;
    private cameraDir = new THREE.Vector3(1, 0.85, 1.15).normalize();

    private stats = { parts: 0, triangles: 0, vertices: 0, loadMs: 0 };
    private box = new THREE.Box3();
    private partNames: string[] = [];
    private formatLabel = '';
    private pointCloud = false;
    private rafId = 0;
    /* IFC: структура, свойства и группы по элементам */
    private ifc: { info: IfcInfo; groups: Map<number, THREE.Group> } | null = null;
    /** SketchUp: узлы дерева в порядке обхода (индекс совпадает с узлом GLB), родители и глубина. */
    private skpFlat: import('openskp').InstancedNode[] | null = null;
    private skpParent: number[] = [];
    private skpDepth: number[] = [];
    private skpCard: HTMLElement | null = null;
    private selectedEmissive = new Map<THREE.MeshStandardMaterial, THREE.Color>();
    private ifcCard: HTMLElement | null = null;

    private constructor(container: HTMLElement) {
        this.container = container;

        this.renderer = new THREE.WebGLRenderer({
            antialias: true,
            preserveDrawingBuffer: true,
            alpha: false,
        });
        this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        this.renderer.setSize(container.clientWidth || 800, container.clientHeight || 600);
        this.renderer.domElement.style.display = 'block';
        container.appendChild(this.renderer.domElement);
        this.renderer.domElement.addEventListener('pointerdown', this.onRulerDown);
        this.renderer.domElement.addEventListener('pointerup', this.onRulerUp);

        this.scene = new THREE.Scene();
        this.scene.background = new THREE.Color('#0d1117');

        this.camera = new THREE.PerspectiveCamera(42, 1, 0.1, 10000);
        this.camera.position.set(100, 80, 120);

        this.controls = new OrbitControls(this.camera, this.renderer.domElement);
        this.controls.enableDamping = true;
        this.controls.dampingFactor = 0.09;
        this.controls.screenSpacePanning = true;
        this.controls.rotateSpeed = 0.9;
        this.controls.zoomSpeed = 0.9;

        // освещение: мягкое окружение + ключевой и заполняющий свет
        this.scene.add(new THREE.HemisphereLight(0xffffff, 0x27303d, 1.5));
        const key = new THREE.DirectionalLight(0xffffff, 2.2);
        key.position.set(1, 2, 1.4);
        this.scene.add(key);
        const fill = new THREE.DirectionalLight(0xbdd4ff, 0.9);
        fill.position.set(-1.4, 0.6, -1);
        this.scene.add(fill);
        const rim = new THREE.DirectionalLight(0xffffff, 0.6);
        rim.position.set(0, -1.2, -1);
        this.scene.add(rim);

        try {
            // без HDR-карты окружения металлические поверхности выглядят «мертво»
            void this.setupEnvironment();
        } catch (error) {
            console.warn('окружение недоступно', error);
        }

        this.baseMaterial = new THREE.MeshStandardMaterial({
            color: DEFAULT_MODEL_COLOR,
            metalness: 0.25,
            roughness: 0.45,
            side: THREE.DoubleSide,
        });
        this.edgeMaterial = new THREE.LineBasicMaterial({ color: 0x101820, transparent: true, opacity: 0.55 });

        this.grid = new THREE.GridHelper(100, 20, 0x2a3a4c, 0x1b2632);
        this.grid.material.depthWrite = false;
        this.axes = new THREE.AxesHelper(50);
        (this.axes.material as THREE.Material).depthWrite = false;

        this.scene.add(this.grid, this.axes, this.root, this.rulerGroup);

        this.observer = new ResizeObserver(() => this.resize());
        this.observer.observe(container);

        this.animate = this.animate.bind(this);
        this.rafId = requestAnimationFrame(this.animate);
    }

    private async setupEnvironment(): Promise<void> {
        const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');
        const pmrem = new THREE.PMREMGenerator(this.renderer);
        this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
        this.scene.environmentIntensity = 0.55;
        pmrem.dispose();
    }

    static async create(container: HTMLElement, options: ModelOpenOptions): Promise<Model3DViewer> {
        const viewer = new Model3DViewer(container);
        await viewer.load(options);
        return viewer;
    }

    /* ------------------------------------------------------------- загрузка */
    private async load({ data, ext, onStatus, parts }: ModelOpenOptions): Promise<void> {
        const started = performance.now();
        onStatus('Разбор модели…');

        let object: THREE.Object3D;
        switch (ext) {
            case 'stl':
                object = this.wrapGeometry(await this.parseStl(data));
                break;
            case 'ply':
                object = this.wrapGeometry(await this.parsePly(data));
                break;
            case 'obj':
                object = await this.parseObj(data);
                break;
            case 'gltf':
            case 'glb':
                object = await this.parseGltf(data);
                break;
            case 'fbx':
                object = await this.parseFbx(data);
                break;
            case '3mf':
                object = await this.parse3mf(data);
                break;
            case 'dae':
                object = await this.parseCollada(data);
                break;
            case '3ds':
                object = await this.parse3ds(data);
                break;
            case 'wrl':
                object = await this.parseVrml(data);
                break;
            case '3dm':
                object = await this.parse3dm(data, onStatus);
                break;
            case 'ifc':
                object = await this.parseIfc(data, onStatus);
                break;
            case 'skp':
                object = await this.parseSkp(data, onStatus);
                break;
            case 'step':
            case 'stp':
            case 'iges':
            case 'igs':
            case 'brep':
                object = await this.parseCad(data, ext, onStatus);
                break;
            case 'assembly':
                object = await this.parseAssembly(parts ?? [], onStatus);
                break;
            default:
                throw new Error(`Формат .${ext} не поддерживается 3D-просмотрщиком`);
        }

        this.formatLabel = ext === 'assembly' ? 'IAM' : ext.toUpperCase();
        this.rulerUnit = ['step', 'stp', 'iges', 'igs', 'brep', 'assembly'].includes(ext) ? 'мм' : ext === 'skp' ? 'мм' : 'ед.';
        this.root.add(object);
        this.root.updateMatrixWorld(true);

        this.collectStats();
        if (this.box.isEmpty()) throw new Error('В файле не найдено геометрии для отображения');

        if (this.edgesEnabled) this.buildEdges();
        this.applyWireframe();
        this.stats.loadMs = performance.now() - started;

        onStatus('Отрисовка…');
        requestAnimationFrame(() => {
            this.resize();
            this.frame(this.cameraDir);
        });
    }

    private wrapGeometry(geometry: THREE.BufferGeometry): THREE.Object3D {
        const material = this.baseMaterial.clone();
        if (geometry.getAttribute('color')) {
            material.vertexColors = true;
            material.color.set(0xffffff);
        }
        this.disposables.push(geometry, material);
        const mesh = new THREE.Mesh(geometry, material);
        mesh.name = 'geometry';
        this.partNames.push('Модель');
        return mesh;
    }

    private async parseStl(data: ArrayBuffer): Promise<THREE.BufferGeometry> {
        const { STLLoader } = await import('three/addons/loaders/STLLoader.js');
        const geometry = new STLLoader().parse(data);
        geometry.computeVertexNormals?.();
        return geometry;
    }

    private async parsePly(data: ArrayBuffer): Promise<THREE.BufferGeometry> {
        const { PLYLoader } = await import('three/addons/loaders/PLYLoader.js');
        const geometry = new PLYLoader().parse(data);
        // облако точек: в PLY без граней индекса нет
        this.pointCloud = !geometry.index && !geometry.getAttribute('normal');
        return geometry;
    }

    private async parseObj(data: ArrayBuffer): Promise<THREE.Object3D> {
        const { OBJLoader } = await import('three/addons/loaders/OBJLoader.js');
        const text = new TextDecoder('utf-8').decode(data);
        const group = new OBJLoader().parse(text);
        let parts = 0;
        group.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (!mesh.isMesh) return;
            parts++;
            // OBJLoader отдаёт MeshPhongMaterial без карты — заменяем на аккуратный технический
            if (!(mesh.material as THREE.MeshStandardMaterial)?.map) {
                mesh.material = this.baseMaterial.clone();
                this.disposables.push(mesh.material as THREE.Material);
            }
            this.disposables.push(mesh.geometry as THREE.BufferGeometry);
        });
        this.partNames.push(`Объектов: ${parts}`);
        return group;
    }

    private async parseGltf(data: ArrayBuffer): Promise<THREE.Object3D> {
        const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
        const loader = new GLTFLoader();
        const gltf = await new Promise<any>((resolve, reject) => {
            loader.parse(data, '', resolve, reject);
        });
        return gltf.scene ?? gltf.scenes?.[0];
    }

    private async parseFbx(data: ArrayBuffer): Promise<THREE.Object3D> {
        const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
        return new FBXLoader().parse(data, '');
    }

    private async parse3mf(data: ArrayBuffer): Promise<THREE.Object3D> {
        const { ThreeMFLoader } = await import('three/addons/loaders/3MFLoader.js');
        return new ThreeMFLoader().parse(data);
    }

    private async parseCollada(data: ArrayBuffer): Promise<THREE.Object3D> {
        const { ColladaLoader } = await import('three/addons/loaders/ColladaLoader.js');
        const text = new TextDecoder('utf-8').decode(data);
        const result = new ColladaLoader().parse(text, '');
        if (!result?.scene) throw new Error('Collada: сцена не найдена');
        return result.scene;
    }

    private async parse3ds(data: ArrayBuffer): Promise<THREE.Object3D> {
        const { TDSLoader } = await import('three/addons/loaders/TDSLoader.js');
        return new TDSLoader().parse(data, '');
    }

    private async parseVrml(data: ArrayBuffer): Promise<THREE.Object3D> {
        const { VRMLLoader } = await import('three/addons/loaders/VRMLLoader.js');
        const text = new TextDecoder('utf-8').decode(data);
        return new VRMLLoader().parse(text, '');
    }

    /**
     * Rhinoceros 3DM: меши объектов берутся из файла; NURBS-грани без сохранённой сетки
     * триангулируются по параметрам поверхности (src/lib/rhino-tess.js).
     */
    private async parse3dm(data: ArrayBuffer, onStatus: (text: string) => void): Promise<THREE.Object3D> {
        const rhino = await loadRhino(onStatus);
        onStatus('Разбор 3DM…');
        const doc = rhino.File3dm.fromByteArray(new Uint8Array(data));
        if (!doc) throw new Error('rhino3dm не смог прочитать файл 3DM');
        const group = new THREE.Group();
        let skipped = 0;
        let fromNurbs = 0;

        const addPart = (positions: number[], indices: number[]) => {
            if (positions.length < 9 || indices.length < 3) return false;
            const buffer = new THREE.BufferGeometry();
            buffer.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
            buffer.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
            buffer.computeVertexNormals();
            const material = this.baseMaterial.clone();
            this.disposables.push(buffer, material);
            const part = new THREE.Mesh(buffer, material);
            part.name = `Объект ${group.children.length + 1}`;
            group.add(part);
            return true;
        };

        for (const object of doc.objects as unknown as Iterable<{ geometry: any }>) {
            const geometry = object.geometry;
            // 1) Готовый меш в файле
            if (typeof geometry?.vertices?.toFloatArray === 'function' && typeof geometry?.faces?.toIntArray === 'function') {
                const positions = geometry.vertices.toFloatArray() as number[];
                const indices = geometry.faces.toIntArray(true) as number[];
                if (addPart(positions, indices)) continue;
                skipped++;
                continue;
            }
            // 2) Брep (поверхности, тела): меш каждой грани, при отсутствии — собственная триангуляция
            let brep: any = null;
            if (typeof geometry?.faces?.count === 'number' && typeof geometry?.faces?.get === 'function') {
                brep = geometry;
            } else if (typeof geometry?.toBrep === 'function') {
                try { brep = geometry.toBrep(true); } catch { brep = null; }
            } else if (typeof geometry?.domain === 'function' && typeof geometry?.evaluate === 'function') {
                try { brep = rhino.Brep.createFromSurface(geometry); } catch { brep = null; }
            }
            if (!brep || typeof brep.faces?.count !== 'number') {
                skipped++;
                continue;
            }
            const positions: number[] = [];
            const indices: number[] = [];
            for (let f = 0; f < brep.faces.count; f++) {
                const face = brep.faces.get(f);
                const mesh = face.getMesh(rhino.MeshType.Render) ?? face.getMesh(rhino.MeshType.Default);
                if (mesh && mesh.vertices && mesh.faces) {
                    const base = positions.length / 3;
                    const p = mesh.vertices.toFloatArray() as number[];
                    const idx = mesh.faces.toIntArray(true) as number[];
                    positions.push(...p);
                    for (const i of idx) indices.push(i + base);
                } else {
                    const tess = tessellateFace(rhino, face);
                    const base = positions.length / 3;
                    positions.push(...tess.positions);
                    for (const i of tess.indices) indices.push(i + base);
                    fromNurbs++;
                }
            }
            if (addPart(positions, indices)) continue;
            skipped++;
        }
        doc.delete?.();
        if (!group.children.length) {
            throw new Error('В 3DM не найдено объектов, которые можно отобразить (меши, поверхности или тела).');
        }
        // Rhino: ось Z вверх → three.js: ось Y вверх
        group.rotateX(-Math.PI / 2);
        this.partNames.push(...group.children.map((child) => child.name));
        const notes: string[] = [];
        if (fromNurbs) notes.push(`граней, построенных по NURBS: ${fromNurbs}`);
        if (skipped) notes.push(`пропущено объектов: ${skipped}`);
        if (notes.length) onStatus(notes.join(', '));
        return group;
    }

    /** IFC (BIM): геометрия по элементам через web-ifc, однопоточный режим; структура и свойства — из той же модели. */
    private async parseIfc(data: ArrayBuffer, onStatus: (text: string) => void): Promise<THREE.Object3D> {
        const api = await loadWebIfc(onStatus);
        const WebIFC = await import('web-ifc');
        onStatus('Разбор IFC…');
        const modelId = api.OpenModel(new Uint8Array(data), { COORDINATE_TO_ORIGIN: true });
        const group = new THREE.Group();
        const groups = new Map<number, THREE.Group>();
        let info: IfcInfo | null = null;
        try {
            // applyLinearScalingFactor: координаты в метрах независимо от единиц файла (мм, м)
            api.StreamAllMeshes(modelId, (flat) => {
                const elementId = flat.expressID;
                let owner = groups.get(elementId);
                if (!owner) {
                    owner = new THREE.Group();
                    owner.userData.expressID = elementId;
                    groups.set(elementId, owner);
                    group.add(owner);
                }
                for (let g = 0; g < flat.geometries.size(); g++) {
                    const placed = flat.geometries.get(g);
                    const geom = api.GetGeometry(modelId, placed.geometryExpressID);
                    const vertexCount = geom.GetVertexDataSize();
                    const indexCount = geom.GetIndexDataSize();
                    if (vertexCount < 6 || indexCount < 3) {
                        geom.delete();
                        continue;
                    }
                    // web-ifc отдаёт вершины чередованием: x, y, z, nx, ny, nz
                    const raw = api.GetVertexArray(geom.GetVertexData(), vertexCount);
                    const idx = new Uint32Array(api.GetIndexArray(geom.GetIndexData(), indexCount));
                    const count = raw.length / 6;
                    const positions = new Float32Array(count * 3);
                    const normals = new Float32Array(count * 3);
                    for (let v = 0; v < count; v++) {
                        positions.set(raw.subarray(v * 6, v * 6 + 3), v * 3);
                        normals.set(raw.subarray(v * 6 + 3, v * 6 + 6), v * 3);
                    }
                    geom.delete();
                    const buffer = new THREE.BufferGeometry();
                    buffer.setAttribute('position', new THREE.BufferAttribute(positions, 3));
                    buffer.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
                    buffer.setIndex(new THREE.BufferAttribute(idx, 1));
                    const material = this.baseMaterial.clone();
                    const c = placed.color;
                    if (c) {
                        material.color = new THREE.Color(c.x, c.y, c.z);
                        if (c.w < 1) {
                            material.transparent = true;
                            material.opacity = c.w;
                        }
                    }
                    this.disposables.push(buffer, material);
                    const part = new THREE.Mesh(buffer, material);
                    part.matrixAutoUpdate = false;
                    part.matrix.fromArray(placed.flatTransformation);
                    owner.add(part);
                }
            }, true);
            try {
                info = readIfcInfo(api, modelId, WebIFC as unknown as Record<string, number>, [...groups.keys()]);
            } catch {
                info = null; // структура и свойства — необязательны: геометрия показывается всё равно
            }
        } finally {
            api.CloseModel(modelId);
        }
        // пустые элементы (без треугольников) не нужны
        for (const [id, owner] of groups) {
            if (!owner.children.length) {
                groups.delete(id);
                group.remove(owner);
            }
        }
        if (!group.children.length) throw new Error('В IFC-файле не найдено геометрии для отображения');
        if (info) this.ifc = { info, groups };
        // состав: тип каждого элемента (имена элементов — в карточке при выборе)
        for (const owner of groups.values()) {
            const id = owner.userData.expressID as number;
            const type = info?.elements.get(id)?.type ?? 'IFC элемент';
            owner.name = type;
            this.partNames.push(type);
        }
        // IFC: ось Z вверх → three.js: ось Y вверх; метры → миллиметры (базовая единица просмотрщика)
        group.rotateX(-Math.PI / 2);
        group.scale.setScalar(1000);
        // матрицы до вычисления рамки камеры: иначе вписывание считает модель без масштаба
        group.updateMatrixWorld(true);
        return group;
    }

    private async parseCad(data: ArrayBuffer, ext: string, onStatus: (text: string) => void): Promise<THREE.Object3D> {
        const occt = await loadOcct(onStatus);
        onStatus('Триангуляция CAD-геометрии…');
        const bytes = new Uint8Array(data);
        const params = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0008, angularDeflection: 0.35 };
        let result;
        if (ext === 'step' || ext === 'stp') result = occt.ReadStepFile(bytes, params);
        else if (ext === 'brep') result = occt.ReadBrepFile(bytes, params);
        else result = occt.ReadIgesFile(bytes, params);

        if (!result?.success || !result.meshes?.length) {
            throw new Error('OpenCascade не смог прочитать файл: возможно, он повреждён или содержит только поверхности без тел');
        }

        const group = this.meshesToGroup(result.meshes);
        const named = result.meshes.map((m, i) => m.name || `Деталь ${i + 1}`);
        this.partNames.push(...named);
        return group;
    }

    /** Сборка: каждая деталь переводится один раз, экземпляры ставятся по матрице. */
    private async parseAssembly(parts: AssemblyPartInput[], onStatus: (text: string, progress?: number) => void): Promise<THREE.Object3D> {
        const occt = await loadOcct(onStatus);
        const params = { linearUnit: 'millimeter', linearDeflectionType: 'bounding_box_ratio', linearDeflection: 0.0008, angularDeflection: 0.35 };
        const templates = new Map<string, THREE.Group>();
        const root = new THREE.Group();
        const total = parts.length;
        parts.forEach((part, index) => {
            let template = templates.get(part.name);
            if (!template) {
                onStatus(`Триангуляция: ${part.name} (${index + 1} из ${total})`, Math.round(((index + 1) / total) * 100));
                const result = occt.ReadStepFile(new Uint8Array(part.data), params);
                if (!result?.success || !result.meshes?.length) {
                    throw new Error(`OpenCascade не смог прочитать деталь «${part.name}»`);
                }
                template = this.meshesToGroup(result.meshes);
                templates.set(part.name, template);
            }
            const instance = template.clone(true);
            instance.name = part.name;
            this.partNames.push(part.name);
            if (part.matrix) {
                instance.matrixAutoUpdate = false;
                instance.matrix.fromArray(part.matrix);
            }
            root.add(instance);
        });
        return root;
    }

    private meshesToGroup(meshes: Array<{ attributes: { position: { array: ArrayLike<number> }; normal?: { array: ArrayLike<number> } }; index?: { array?: ArrayLike<number> }; color?: number[]; name?: string }>): THREE.Group {
        const group = new THREE.Group();
        meshes.forEach((mesh, index) => {
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.Float32BufferAttribute(mesh.attributes.position.array, 3));
            if (mesh.attributes.normal) {
                geometry.setAttribute('normal', new THREE.Float32BufferAttribute(mesh.attributes.normal.array, 3));
            } else {
                geometry.computeVertexNormals();
            }
            if (mesh.index?.array?.length) {
                geometry.setIndex(new THREE.BufferAttribute(new Uint32Array(mesh.index.array), 1));
            }
            const material = this.baseMaterial.clone();
            if (Array.isArray(mesh.color) && mesh.color.length >= 3) {
                material.color = new THREE.Color(mesh.color[0], mesh.color[1], mesh.color[2]);
            }
            this.disposables.push(geometry, material);
            const part = new THREE.Mesh(geometry, material);
            part.name = mesh.name || `Деталь ${index + 1}`;
            group.add(part);
        });
        return group;
    }

    /* ------------------------------------------------------------- статистика */
    private collectStats(): void {
        let triangles = 0;
        let vertices = 0;
        let parts = 0;
        this.box.makeEmpty();
        this.root.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (!(mesh as unknown as { isMesh?: boolean }).isMesh || !mesh.geometry) {
                if ((child as THREE.Points).isPoints) parts++;
                return;
            }
            parts++;
            const geometry = mesh.geometry as THREE.BufferGeometry;
            const position = geometry.getAttribute('position');
            vertices += position?.count ?? 0;
            triangles += geometry.index ? geometry.index.count / 3 : (position?.count ?? 0) / 3;
            geometry.computeBoundingBox();
            if (geometry.boundingBox) {
                const box = geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld);
                this.box.union(box);
            }
        });
        this.stats = { parts, triangles: Math.round(triangles), vertices, loadMs: this.stats.loadMs };
    }

    /* ---------------------------------------------------------------- камера */
    private frame(direction: THREE.Vector3): void {
        if (this.box.isEmpty()) return;
        const size = this.box.getSize(new THREE.Vector3());
        const center = this.box.getCenter(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z) || 1;
        const fov = (this.camera.fov * Math.PI) / 180;
        const distance = (maxDim / 2 / Math.sin(fov / 2)) * 1.25;

        this.cameraDir.copy(direction).normalize();
        this.camera.position.copy(center).addScaledVector(this.cameraDir, distance);
        this.camera.near = Math.max(distance / 2000, 0.001);
        this.camera.far = distance * 40 + maxDim * 10;
        this.camera.updateProjectionMatrix();

        this.controls.target.copy(center);
        this.controls.minDistance = maxDim * 0.02;
        this.controls.maxDistance = distance * 12;
        this.controls.update();

        // сетка и оси — в масштабе модели
        const gridSize = maxDim * 1.6;
        this.grid.scale.setScalar(gridSize / 100);
        this.grid.position.set(center.x, this.box.min.y - maxDim * 0.002, center.z);
        this.axes.scale.setScalar((maxDim * 0.5) / 50);
        this.axes.position.copy(center);
        this.axes.position.y = this.box.min.y;
    }

    fit(): void {
        this.frame(this.cameraDir);
    }

    private setView(direction: THREE.Vector3): void {
        this.frame(direction);
    }

    resize(): void {
        const width = this.container.clientWidth;
        const height = this.container.clientHeight;
        if (!width || !height) return;
        this.renderer.setSize(width, height, true);
        this.camera.aspect = width / height;
        this.camera.updateProjectionMatrix();
    }

    /* ---------------------------------------------------------------- рендер */
    private animate(): void {
        this.rafId = requestAnimationFrame(this.animate);
        this.controls.update();
        this.renderer.render(this.scene, this.camera);
    }

    private applyWireframe(): void {
        this.root.traverse((child) => {
            const material = (child as THREE.Mesh).material;
            if (!material) return;
            const materials = Array.isArray(material) ? material : [material];
            for (const item of materials) {
                if ('wireframe' in item) (item as THREE.MeshStandardMaterial).wireframe = this.wireframe;
            }
        });
    }

    private buildEdges(): void {
        this.clearEdges();
        const group = new THREE.Group();
        this.root.updateMatrixWorld(true);
        this.root.traverse((child) => {
            const mesh = child as THREE.Mesh;
            if (!(mesh as unknown as { isMesh?: boolean }).isMesh || !mesh.geometry) return;
            const geometry = mesh.geometry as THREE.BufferGeometry;
            const position = geometry.getAttribute('position');
            const triangleCount = geometry.index ? geometry.index.count / 3 : (position?.count ?? 0) / 3;
            if (triangleCount > 400_000) return; // слишком тяжёлая сетка для рёбер
            const edges = new THREE.EdgesGeometry(geometry, 30);
            const lines = new THREE.LineSegments(edges, this.edgeMaterial);
            lines.applyMatrix4(mesh.matrixWorld);
            group.add(lines);
            this.disposables.push(edges);
        });
        this.edgesGroup = group;
        this.scene.add(group);
        this.edgeMaterial.visible = true;
    }

    private clearEdges(): void {
        if (!this.edgesGroup) return;
        this.edgesGroup.traverse((child) => {
            const lines = child as THREE.LineSegments;
            lines.geometry?.dispose();
        });
        this.scene.remove(this.edgesGroup);
        this.edgesGroup = null;
    }

    /* -------------------------------------------------------------- панели */
    panels(): PanelSection[] {
        const size = this.box.getSize(new THREE.Vector3());
        const model: MetaItem[] = [
            { label: 'Загрузчик', value: this.formatLabel || '—', mono: true },
            { label: 'Объектов', value: formatNumber(this.stats.parts) },
            { label: 'Треугольников', value: formatNumber(this.stats.triangles) },
            { label: 'Вершин', value: formatNumber(this.stats.vertices) },
            {
                label: 'Габариты',
                value: `${formatNumber(size.x, 1)} × ${formatNumber(size.y, 1)} × ${formatNumber(size.z, 1)}`,
                mono: true,
            },
            { label: 'Наибольший размер', value: formatLength(Math.max(size.x, size.y, size.z)) },
            { label: 'Обработка', value: `${Math.round(this.stats.loadMs)} мс` },
        ];

        const sections: PanelSection[] = [{ title: 'Модель', items: model }];

        if (this.skpFlat) {
            const flat = this.skpFlat;
            const lines: MetaItem[] = [];
            const layers = new Set<string>();
            for (let i = 1; i < flat.length; i++) {
                const node = flat[i];
                if (node.layer) layers.add(node.layer);
                if (lines.length < 60) {
                    const name = node.name || node.definitionName || 'Компонент';
                    lines.push({
                        label: `${'\u2003'.repeat(Math.max(0, this.skpDepth[i] - 1))}${name}`,
                        value: node.layer ?? '',
                    });
                }
            }
            const total = flat.length - 1;
            sections.push({
                title: `SketchUp: дерево (${total})`,
                items: lines,
                note: total > 60
                    ? `Показаны первые 60 из ${total}. Справа — слой. Слоёв в файле: ${layers.size}. Нажмите на деталь, чтобы увидеть атрибуты.`
                    : `Справа — слой. Слоёв в файле: ${layers.size}. Нажмите на деталь, чтобы увидеть атрибуты.`,
            });
        }

        if (this.ifc) {
            const info = this.ifc.info;
            const items: MetaItem[] = [];
            if (info.project) items.push({ label: 'Проект', value: info.project.name || '—' });
            items.push({ label: 'Элементов', value: formatNumber(info.stats.elements) });
            items.push({ label: 'Наборов свойств', value: formatNumber(info.stats.psets) });
            for (const storey of info.storeys) {
                items.push({ label: storey.name || 'Этаж', value: `${storey.elements} эл.` });
            }
            sections.push({
                title: 'IFC: структура',
                items,
                note: 'Нажмите на элемент в модели, чтобы увидеть его свойства.',
            });
        }

        // список деталей показываем, только если имена действительно различаются
        const counts = new Map<string, number>();
        for (const name of this.partNames) counts.set(name, (counts.get(name) ?? 0) + 1);
        if (counts.size > 1) {
            const list = [...counts.entries()].slice(0, 24).map(([name, count]) => ({
                label: name,
                value: count > 1 ? `×${count}` : '',
            }));
            sections.push({
                title: `Состав (${this.partNames.length} тел)`,
                items: list,
                note: counts.size > 24 ? 'Показаны первые 24 имени.' : undefined,
            });
        }
        return sections;
    }

    /** SketchUp (.skp): геометрия и дерево читаются библиотекой openskp (MIT). Экземпляры сохраняются как узлы GLB. */
    private async parseSkp(data: ArrayBuffer, onStatus: (text: string) => void): Promise<THREE.Object3D> {
        onStatus('Чтение SketchUp…');
        const { buildInstancedScene, toInstancedGLB } = await import('openskp');
        const scene = buildInstancedScene(data);
        if (!scene.bounds) throw new Error('В файле SketchUp нет геометрии');

        // обход дерева в том же порядке, в каком openskp пишет узлы GLB
        const flat: import('openskp').InstancedNode[] = [];
        const parent: number[] = [];
        const depth: number[] = [];
        const walk = (node: import('openskp').InstancedNode, par: number, d: number): void => {
            const index = flat.length;
            flat.push(node);
            parent.push(par);
            depth.push(d);
            for (const child of node.children) walk(child, index, d + 1);
        };
        walk(scene.sceneHierarchy, -1, 0);
        this.skpFlat = flat;
        this.skpParent = parent;
        this.skpDepth = depth;

        onStatus('Сборка сцены…');
        const glb = toInstancedGLB(scene, { textures: true });
        const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
        const gltf = await new Promise<any>((resolve, reject) => {
            new GLTFLoader().parse(glb.buffer.slice(glb.byteOffset, glb.byteOffset + glb.byteLength) as ArrayBuffer, '', resolve, reject);
        });
        const nodeCount: number = gltf.parser?.json?.nodes?.length ?? 0;
        const group = new THREE.Group();
        group.add(gltf.scene);
        // GLB в метрах; просмотрщик считает в миллиметрах, как и для IFC
        group.scale.setScalar(1000);

        if (nodeCount === flat.length) {
            for (let i = 0; i < nodeCount; i++) {
                const obj: THREE.Object3D = await gltf.parser.getDependency('node', i);
                obj.userData.skpIndex = i;
            }
            // каждый меш помечаем ближайшим узлом дерева, чтобы выбрать элемент по мешу
            group.traverse((o) => {
                if (!(o as THREE.Mesh).isMesh) return;
                let p: THREE.Object3D | null = o;
                while (p && p.userData.skpIndex === undefined) p = p.parent;
                o.userData.skpMesh = p?.userData.skpIndex ?? -1;
            });
        } else {
            console.warn('openskp: число узлов GLB не совпадает с деревом, выбор элементов отключён');
            this.skpFlat = null;
        }
        return group;
    }

    /* ------------------------------------------------------------- линейка */
    private onRulerDown = (event: PointerEvent): void => {
        this.rulerDown = { x: event.clientX, y: event.clientY };
    };

    private onRulerUp = (event: PointerEvent): void => {
        const down = this.rulerDown;
        this.rulerDown = null;
        if (!down) return;
        // сдвиг мыши — это вращение модели, а не выбор точки
        if (Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4) return;
        if (!this.rulerOn) {
            this.pickElement(event);
            return;
        }
        const rect = this.renderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1,
        );
        this.rulerRaycaster.setFromCamera(ndc, this.camera);
        const hit = this.rulerRaycaster
            .intersectObject(this.root, true)
            .find((h) => (h.object as THREE.Mesh).isMesh);
        if (hit) this.addRulerPoint(hit.point.clone());
    };

    /* ----------------------------------------------------- IFC: выбор элемента */
    private pickElement(event: PointerEvent): void {
        if (this.skpFlat) {
            this.pickSkp(event);
            return;
        }
        if (!this.ifc) return;
        const rect = this.renderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1,
        );
        this.rulerRaycaster.setFromCamera(ndc, this.camera);
        const hit = this.rulerRaycaster.intersectObject(this.root, true).find((h) => (h.object as THREE.Mesh).isMesh);
        const id = hit?.object.parent?.userData?.expressID as number | undefined;
        if (id === undefined) {
            this.clearSelection();
            return;
        }
        this.selectElement(id);
    }

    private selectElement(id: number): void {
        if (!this.ifc) return;
        this.clearSelection();
        const owner = this.ifc.groups.get(id);
        if (!owner) return;
        for (const child of owner.children) {
            const mesh = child as THREE.Mesh;
            const material = mesh.material as THREE.MeshStandardMaterial;
            this.selectedEmissive.set(material, material.emissive.clone());
            material.emissive.set(0x3b82f6);
        }
        this.showCard(this.ifc.info.elements.get(id), id);
    }

    private clearSelection(): void {
        for (const [material, color] of this.selectedEmissive) material.emissive.copy(color);
        this.selectedEmissive.clear();
        this.ifcCard?.remove();
        this.ifcCard = null;
        this.skpCard?.remove();
        this.skpCard = null;
    }

    private showCard(element: IfcElementInfo | undefined, id: number): void {
        const card = document.createElement('div');
        card.style.cssText =
            'position:absolute;left:12px;bottom:12px;z-index:12;max-width:360px;max-height:60%;overflow:auto;' +
            'background:rgba(15,23,42,0.94);border:1px solid #334155;border-radius:8px;padding:10px 12px;color:#e2e8f0;font-size:13px;';
        const line = (text: string, css = '') => {
            const div = document.createElement('div');
            div.style.cssText = css;
            div.textContent = text;
            return div;
        };
        const close = document.createElement('button');
        close.textContent = '×';
        close.style.cssText = 'float:right;background:none;border:none;color:#94a3b8;font-size:18px;cursor:pointer;';
        close.onclick = () => this.clearSelection();
        card.appendChild(close);
        card.appendChild(line(element?.type ?? `IFC #${id}`, 'font-weight:600;color:#38bdf8;'));
        card.appendChild(line(element?.name || '(без имени)', 'margin-bottom:6px;'));
        if (element) {
            if (element.storey) card.appendChild(line(`Этаж: ${element.storey}`, 'color:#94a3b8;'));
            if (element.globalId) card.appendChild(line(`GlobalId: ${element.globalId}`, 'color:#94a3b8;font-family:ui-monospace,monospace;font-size:11px;word-break:break-all;'));
            let rows = 0;
            for (const pset of element.psets) {
                if (rows > 300) break;
                card.appendChild(line(`${pset.kind === 'quantity' ? 'Количества' : 'Свойства'}: ${pset.name}`, 'margin-top:8px;font-weight:600;color:#94a3b8;'));
                for (const prop of pset.props) {
                    if (rows++ > 300) break;
                    const row = document.createElement('div');
                    row.style.cssText = 'display:grid;grid-template-columns:auto 1fr;gap:2px 10px;';
                    const k = document.createElement('div');
                    k.style.color = '#94a3b8';
                    k.textContent = prop.name;
                    const v = document.createElement('div');
                    v.style.wordBreak = 'break-word';
                    v.textContent = prop.value;
                    row.append(k, v);
                    card.appendChild(row);
                }
            }
            if (!element.psets.length) card.appendChild(line('Наборов свойств нет', 'color:#64748b;margin-top:6px;'));
        }
        this.container.appendChild(card);
        this.ifcCard = card;
    }

    /* ----------------------------------------------------- SketchUp: выбор узла */
    private pickSkp(event: PointerEvent): void {
        const rect = this.renderer.domElement.getBoundingClientRect();
        const ndc = new THREE.Vector2(
            ((event.clientX - rect.left) / rect.width) * 2 - 1,
            -((event.clientY - rect.top) / rect.height) * 2 + 1,
        );
        this.rulerRaycaster.setFromCamera(ndc, this.camera);
        const hit = this.rulerRaycaster.intersectObject(this.root, true).find((h) => (h.object as THREE.Mesh).isMesh);
        const index = hit?.object.userData?.skpMesh as number | undefined;
        if (index === undefined || index < 0) {
            this.clearSelection();
            return;
        }
        this.selectSkp(index);
    }

    private selectSkp(index: number): void {
        this.clearSelection();
        this.root.traverse((o) => {
            const mesh = o as THREE.Mesh;
            if (!mesh.isMesh || mesh.userData.skpMesh !== index) return;
            const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
            for (const m of materials) {
                const material = m as THREE.MeshStandardMaterial;
                if (!material.emissive || this.selectedEmissive.has(material)) continue;
                this.selectedEmissive.set(material, material.emissive.clone());
                material.emissive.set(0x3b82f6);
            }
        });
        this.showSkpCard(index);
    }

    private showSkpCard(index: number): void {
        const flat = this.skpFlat;
        if (!flat) return;
        const node = flat[index];
        const card = document.createElement('div');
        card.style.cssText =
            'position:absolute;left:12px;bottom:12px;z-index:12;max-width:360px;max-height:60%;overflow:auto;' +
            'background:rgba(15,23,42,0.94);border:1px solid #334155;border-radius:8px;padding:10px 12px;color:#e2e8f0;font-size:13px;';
        const line = (text: string, css = '') => {
            const div = document.createElement('div');
            div.style.cssText = css;
            div.textContent = text;
            return div;
        };
        const close = document.createElement('button');
        close.textContent = '×';
        close.style.cssText = 'float:right;background:none;border:none;color:#94a3b8;font-size:18px;cursor:pointer;';
        close.onclick = () => this.clearSelection();
        card.appendChild(close);

        const path: string[] = [];
        for (let p = this.skpParent[index]; p > 0; p = this.skpParent[p]) path.unshift(flat[p].name || flat[p].definitionName);
        card.appendChild(line(node.name || node.definitionName || 'Компонент', 'font-weight:600;color:#38bdf8;'));
        if (node.definitionName && node.definitionName !== node.name) card.appendChild(line(`Определение: ${node.definitionName}`, 'color:#94a3b8;'));
        if (path.length) card.appendChild(line(`Путь: ${path.join(' › ')}`, 'color:#94a3b8;'));
        if (node.layer) card.appendChild(line(`Слой: ${node.layer}`, 'color:#94a3b8;'));
        if (node.guid) card.appendChild(line(`GUID: ${node.guid}`, 'color:#94a3b8;font-family:ui-monospace,monospace;font-size:11px;word-break:break-all;'));
        const [px, py, pz] = node.positionMm;
        card.appendChild(line(`Положение, мм: ${formatNumber(px, 1)}, ${formatNumber(py, 1)}, ${formatNumber(pz, 1)}`, 'color:#94a3b8;font-size:12px;'));

        const sections: [string, Record<string, string>][] = [];
        if (Object.keys(node.properties).length) sections.push(['Атрибуты компонента', node.properties]);
        for (const [dict, values] of Object.entries(node.attributeDictionaries)) sections.push([`Словарь: ${dict}`, values]);
        for (const [title, values] of sections) {
            card.appendChild(line(title, 'margin-top:8px;font-weight:600;color:#94a3b8;'));
            for (const [key, value] of Object.entries(values)) {
                const row = document.createElement('div');
                row.style.cssText = 'display:grid;grid-template-columns:auto 1fr;gap:2px 10px;';
                const k = document.createElement('div');
                k.style.color = '#94a3b8';
                k.textContent = key;
                const v = document.createElement('div');
                v.style.wordBreak = 'break-word';
                v.textContent = value;
                row.append(k, v);
                card.appendChild(row);
            }
        }
        if (!sections.length) card.appendChild(line('Атрибутов нет', 'color:#64748b;margin-top:6px;'));

        this.container.appendChild(card);
        this.skpCard = card;
    }

    private addRulerPoint(point: THREE.Vector3): void {
        if (this.rulerPoints.length === 2) this.clearRuler();
        this.rulerPoints.push(point);
        const size = this.box.isEmpty() ? 1 : this.box.getSize(new THREE.Vector3()).length();
        const marker = new THREE.Mesh(
            new THREE.SphereGeometry(size * 0.004, 12, 8),
            new THREE.MeshBasicMaterial({ color: 0xffb020, depthTest: false }),
        );
        marker.position.copy(point);
        marker.renderOrder = 10;
        this.rulerGroup.add(marker);

        if (this.rulerPoints.length === 2) {
            const [a, b] = this.rulerPoints;
            const line = new THREE.Line(
                new THREE.BufferGeometry().setFromPoints([a, b]),
                new THREE.LineBasicMaterial({ color: 0xffb020, depthTest: false }),
            );
            line.renderOrder = 9;
            this.rulerGroup.add(line);
            const d = a.distanceTo(b);
            const dx = Math.abs(b.x - a.x);
            const dy = Math.abs(b.y - a.y);
            const dz = Math.abs(b.z - a.z);
            const u = this.rulerUnit;
            this.rulerText = `${d.toFixed(2)} ${u}  (ΔX ${dx.toFixed(2)}, ΔY ${dy.toFixed(2)}, ΔZ ${dz.toFixed(2)})`;
        } else {
            this.rulerText = 'выберите вторую точку';
        }
    }

    private clearRuler(): void {
        for (const child of [...this.rulerGroup.children]) {
            const mesh = child as THREE.Mesh;
            mesh.geometry?.dispose();
            (mesh.material as THREE.Material | undefined)?.dispose();
            this.rulerGroup.remove(child);
        }
        this.rulerPoints = [];
        this.rulerText = '';
    }

    private toggleRuler(): void {
        this.rulerOn = !this.rulerOn;
        this.renderer.domElement.style.cursor = this.rulerOn ? 'crosshair' : '';
        if (this.rulerOn && this.rulerPoints.length === 0) this.rulerText = 'кликните первую точку на модели';
    }

    /* -------------------------------------------------------------- кнопки */
    toolbar(): ToolButton[] {
        return [
            {
                id: 'ruler', label: 'Линейка', icon: 'ruler', group: 'measure', active: this.rulerOn,
                title: 'Измерение: кликните две точки на модели',
                onClick: () => this.toggleRuler(),
            },
            {
                id: 'ruler-clear', label: 'Очистить', icon: 'reset', group: 'measure',
                title: 'Удалить измерение линейкой',
                onClick: () => this.clearRuler(),
            },
            { id: 'fit', label: 'Вписать', icon: 'fit', group: 'view', title: 'Вписать модель в окно (F)', onClick: () => this.fit() },
            { id: 'iso', label: 'Изо', icon: 'iso', group: 'view', title: 'Изометрический вид', onClick: () => this.setView(new THREE.Vector3(1, 0.85, 1.15)) },
            { id: 'front', label: 'Спереди', icon: 'front', group: 'view', title: 'Вид спереди', onClick: () => this.setView(new THREE.Vector3(0, 0, 1)) },
            { id: 'top', label: 'Сверху', icon: 'top', group: 'view', title: 'Вид сверху', onClick: () => this.setView(new THREE.Vector3(0, 1, 0.0001)) },
            { id: 'right', label: 'Сбоку', icon: 'right', group: 'view', title: 'Вид справа', onClick: () => this.setView(new THREE.Vector3(1, 0, 0)) },
            {
                id: 'wireframe', label: 'Сетка', icon: 'wireframe', group: 'display', active: this.wireframe,
                title: 'Каркасный режим (W)',
                onClick: () => {
                    this.wireframe = !this.wireframe;
                    this.applyWireframe();
                },
            },
            {
                id: 'edges', label: 'Рёбра', icon: 'edges', group: 'display', active: this.edgesEnabled,
                title: 'Показывать рёбра (E)',
                onClick: () => {
                    this.edgesEnabled = !this.edgesEnabled;
                    if (this.edgesEnabled) this.buildEdges();
                    else this.clearEdges();
                },
            },
            {
                id: 'grid', label: 'Сетка пола', icon: 'grid', group: 'display', active: this.gridEnabled,
                title: 'Показать/скрыть сетку (G)',
                onClick: () => {
                    this.gridEnabled = !this.gridEnabled;
                    this.grid.visible = this.gridEnabled;
                },
            },
            {
                id: 'axes', label: 'Оси', icon: 'axes', group: 'display', active: this.axesEnabled,
                title: 'Показать/скрыть оси координат',
                onClick: () => {
                    this.axesEnabled = !this.axesEnabled;
                    this.axes.visible = this.axesEnabled;
                },
            },
            {
                id: 'shot', label: 'Снимок', icon: 'camera', group: 'export', title: 'Сохранить вид в PNG',
                onClick: async () => {
                    const blob = await this.screenshot();
                    if (!blob) return;
                    downloadBlob(blob, 'модель.png');
                },
            },
        ];
    }

    statusText(): string {
        const cloud = this.pointCloud ? 'облако точек · ' : '';
        const rule = this.rulerText ? ` · линейка: ${this.rulerText}` : '';
        return `${cloud}треугольников: ${formatNumber(this.stats.triangles)} · объектов: ${formatNumber(this.stats.parts)}${rule}`;
    }

    async screenshot(): Promise<Blob | null> {
        this.renderer.render(this.scene, this.camera);
        return new Promise((resolve) => this.renderer.domElement.toBlob((blob) => resolve(blob), 'image/png'));
    }

    destroy(): void {
        cancelAnimationFrame(this.rafId);
        this.observer.disconnect();
        this.controls.dispose();
        this.clearEdges();
        this.root.traverse((child) => {
            const mesh = child as THREE.Mesh;
            mesh.geometry?.dispose?.();
        });
        for (const item of this.disposables) item.dispose?.();
        this.baseMaterial.dispose();
        this.edgeMaterial.dispose();
        this.grid.geometry.dispose();
        (this.grid.material as THREE.Material).dispose();
        this.axes.geometry.dispose();
        (this.axes.material as THREE.Material).dispose();
        this.renderer.dispose();
        this.renderer.forceContextLoss?.();
        this.renderer.domElement.removeEventListener('pointerdown', this.onRulerDown);
        this.renderer.domElement.removeEventListener('pointerup', this.onRulerUp);
        this.clearRuler();
        this.clearSelection();
        this.renderer.domElement.remove();
        this.scene.clear();
    }
}
