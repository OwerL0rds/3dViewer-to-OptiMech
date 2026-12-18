/**
 * Облачная конвертация Autodesk Platform Services (APS, Model Derivative): IPT/IAM → STEP.
 * Файл уходит на сервер Autodesk ТОЛЬКО по явному выбору пользователя (кнопка «Открыть в 3D»).
 * Ключи APS (Client ID / Client Secret) хранятся только в localStorage этого браузера.
 * После конвертации временный объект и перевод удаляются.
 */

const API = 'https://developer.api.autodesk.com';
const CRED_KEY = 'cad-viewer.aps';
const SCOPES = 'bucket:create bucket:read data:read data:write data:create';

export interface ApsCredentials {
    clientId: string;
    clientSecret: string;
}

export class ApsError extends Error {}

export function loadApsCredentials(): ApsCredentials | null {
    try {
        const raw = localStorage.getItem(CRED_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as Partial<ApsCredentials>;
        if (parsed.clientId && parsed.clientSecret) {
            return { clientId: parsed.clientId, clientSecret: parsed.clientSecret };
        }
    } catch {
        /* повреждённая запись — считаем, что ключей нет */
    }
    return null;
}

export function saveApsCredentials(creds: ApsCredentials): void {
    localStorage.setItem(CRED_KEY, JSON.stringify(creds));
}

export function clearApsCredentials(): void {
    localStorage.removeItem(CRED_KEY);
}

let tokenCache: { key: string; token: string; expires: number } | null = null;

async function getToken(creds: ApsCredentials): Promise<string> {
    if (tokenCache && tokenCache.key === creds.clientId && Date.now() < tokenCache.expires - 60_000) {
        return tokenCache.token;
    }
    const res = await fetch(`${API}/authentication/v2/token`, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            Authorization: `Basic ${btoa(`${creds.clientId}:${creds.clientSecret}`)}`,
        },
        body: new URLSearchParams({ grant_type: 'client_credentials', scope: SCOPES }),
    });
    if (!res.ok) {
        tokenCache = null;
        throw new ApsError(
            res.status === 400 || res.status === 401 || res.status === 403
                ? 'Autodesk отклонил Client ID или Client Secret. Проверьте ключи приложения APS.'
                : `Авторизация APS не удалась (${res.status})`,
        );
    }
    const json = (await res.json()) as { access_token: string; expires_in: number };
    tokenCache = { key: creds.clientId, token: json.access_token, expires: Date.now() + json.expires_in * 1000 };
    return json.access_token;
}

async function apsCall(
    token: string,
    path: string,
    init: { method: string; body?: BodyInit | null; json?: unknown; headers?: Record<string, string> },
    what: string,
): Promise<Response> {
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) };
    let body = init.body ?? null;
    if (init.json !== undefined) {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(init.json);
    }
    const res = await fetch(`${API}${path}`, { method: init.method, headers, body });
    if (!res.ok && res.status !== 409) {
        const text = (await res.text().catch(() => '')).slice(0, 200);
        throw new ApsError(`${what}: ошибка ${res.status}${text ? ` — ${text}` : ''}`);
    }
    return res;
}

const toUrn = (value: string): string =>
    btoa(value).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface ManifestNode {
    type?: string;
    role?: string;
    name?: string;
    urn?: string;
    mime?: string;
    children?: ManifestNode[];
}

interface Manifest {
    status: string;
    progress?: string;
    derivatives?: { outputType: string; status: string; messages?: { message?: string }[]; children?: ManifestNode[] }[];
}

/** Ищет файл STEP среди результатов перевода (не миниатюру и не служебные файлы). */
function findStepResource(nodes: ManifestNode[] | undefined): string | null {
    for (const node of nodes ?? []) {
        if (node.urn && node.type === 'resource' && node.role !== 'thumbnail') {
            const name = node.name ?? '';
            if (/\.(stp|step)$/i.test(name) || /step/i.test(node.role ?? '') || /step/i.test(node.mime ?? '')) {
                return node.urn;
            }
        }
        const deeper = findStepResource(node.children);
        if (deeper) return deeper;
    }
    return null;
}

export interface ApsConvertResult {
    /** Байты STEP-файла */
    data: ArrayBuffer;
}

/**
 * Конвертирует IPT/IAM в STEP через APS. Временные данные на сервере удаляются в любом случае.
 * onStatus получает текст и (по возможности) прогресс 0..1.
 */
export async function convertInventorToStep(
    file: File,
    creds: ApsCredentials,
    onStatus: (text: string, progress?: number) => void,
): Promise<ApsConvertResult> {
    onStatus('Авторизация в Autodesk APS…', 0.02);
    const token = await getToken(creds);

    const bucket = `cadviewer-${creds.clientId.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 32)}`;
    const safeName = file.name.replace(/[^A-Za-z0-9._-]/g, '_');
    const object = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}-${safeName}`;
    const objectPath = `/oss/v2/buckets/${bucket}/objects/${encodeURIComponent(object)}`;
    let urn: string | null = null;

    try {
        onStatus('Создание временного хранилища APS…', 0.05);
        await apsCall(
            token,
            '/oss/v2/buckets',
            { method: 'POST', json: { bucketKey: bucket, policyKey: 'transient' } },
            'Создание хранилища',
        );

        onStatus('Загрузка файла в Autodesk APS…', 0.1);
        const signRes = await apsCall(token, `${objectPath}/signeds3upload`, { method: 'GET' }, 'Подготовка загрузки');
        const sign = (await signRes.json()) as { uploadKey: string; urls: string[] };
        const put = await fetch(sign.urls[0], { method: 'PUT', body: file });
        if (!put.ok) throw new ApsError(`Загрузка файла в APS не удалась (${put.status})`);
        await apsCall(
            token,
            `${objectPath}/signeds3upload`,
            { method: 'POST', json: { uploadKey: sign.uploadKey } },
            'Завершение загрузки',
        );
        urn = toUrn(`urn:adsk.objects:os.object:${bucket}/${object}`);

        onStatus('Перевод в STEP на сервере Autodesk…', 0.3);
        await apsCall(
            token,
            '/modelderivative/v2/designdata/job',
            {
                method: 'POST',
                json: { input: { urn }, output: { formats: [{ type: 'step' }] } },
                headers: { 'x-ads-force': 'true' },
            },
            'Запуск перевода',
        );

        // Ожидание результата: до 10 минут
        const deadline = Date.now() + 10 * 60_000;
        let stepUrn: string | null = null;
        while (Date.now() < deadline) {
            const manifestRes = await apsCall(token, `/modelderivative/v2/designdata/${urn}/manifest`, { method: 'GET' }, 'Статус перевода');
            const manifest = (await manifestRes.json()) as Manifest;
            if (manifest.status === 'failed') {
                throw new ApsError('Autodesk не смог перевести файл в STEP. Возможно, файл повреждён или защищён.');
            }
            const progress = Number.parseFloat(manifest.progress ?? '0');
            const percent = Number.isFinite(progress) ? Math.round(progress) : null;
            onStatus(percent === null ? 'Перевод в STEP…' : `Перевод в STEP… ${percent}%`, 0.3 + 0.5 * ((percent ?? 0) / 100));
            if (manifest.status === 'success') {
                const derivative = manifest.derivatives?.find((d) => d.outputType === 'step' && d.status === 'success');
                if (!derivative) {
                    const message = manifest.derivatives?.flatMap((d) => d.messages ?? []).map((m) => m.message).join('; ');
                    throw new ApsError(`Перевод в STEP не дал результата${message ? `: ${message}` : ''}`);
                }
                stepUrn = findStepResource(derivative.children);
                if (!stepUrn) throw new ApsError('В результате перевода не найден файл STEP');
                break;
            }
            await sleep(3000);
        }
        if (!stepUrn) throw new ApsError('Перевод в APS занял слишком долго (более 10 минут)');

        onStatus('Загрузка STEP с сервера Autodesk…', 0.85);
        const download = await apsCall(
            token,
            `/modelderivative/v2/designdata/${urn}/manifest/${encodeURIComponent(stepUrn)}`,
            { method: 'GET' },
            'Скачивание STEP',
        );
        const data = await download.arrayBuffer();
        if (data.byteLength < 100) throw new ApsError('Autodesk вернул пустой STEP-файл');
        // ZIP-архив (сигнатура PK) здесь не поддерживаем
        const head = new Uint8Array(data, 0, 2);
        if (head[0] === 0x50 && head[1] === 0x4b) throw new ApsError('Autodesk вернул архив вместо STEP-файла');
        return { data };
    } finally {
        // Удаляем временные данные на сервере (best effort)
        try {
            if (urn) {
                await apsCall(token, `/modelderivative/v2/designdata/${urn}/manifest`, { method: 'DELETE' }, 'Очистка');
            }
            await apsCall(token, objectPath, { method: 'DELETE' }, 'Очистка файла');
        } catch {
            /* не критично: хранилище transient и очищается автоматически */
        }
    }
}
