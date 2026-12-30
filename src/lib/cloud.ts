/**
 * Личное облако чертежей на Supabase: вход по логину и паролю, загрузка и открытие своих файлов.
 * Без входа ни просмотр, ни загрузка недоступны. Защиту обеспечивают правила Row Level Security
 * на стороне Supabase (см. инструкцию); публичный ключ в коде безопасен, секретный ключ здесь не используется.
 */

const SUPABASE_URL = 'https://myixgpcjcatccmvwfkqz.supabase.co';
const SUPABASE_KEY = 'sb_publishable_B20gM8IGjxcOtFxBIQV13g_onG-u4jM';
const BUCKET = 'drawings';
const STORAGE_KEY = 'cad-viewer-cloud-session';

interface Session {
    access_token: string;
    refresh_token: string;
    expires_at: number; // unix seconds
    user_id: string;
    email: string;
}

interface FileRow {
    id: string;
    name: string;
    path: string;
    size: number | null;
    created_at: string;
}

function loadSession(): Session | null {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        return raw ? (JSON.parse(raw) as Session) : null;
    } catch {
        return null;
    }
}

function saveSession(s: Session | null): void {
    if (s) localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    else localStorage.removeItem(STORAGE_KEY);
}

function decodeJwt(token: string): { sub: string; email?: string } {
    const part = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/');
    return JSON.parse(atob(part));
}

async function authRequest(body: Record<string, string>, grant: string): Promise<Session> {
    const res = await fetch(`${SUPABASE_URL}/auth/v1/token?grant_type=${grant}`, {
        method: 'POST',
        headers: { apikey: SUPABASE_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error_description || data.msg || 'Не удалось войти');
    const claims = decodeJwt(data.access_token);
    return {
        access_token: data.access_token,
        refresh_token: data.refresh_token,
        expires_at: Math.floor(Date.now() / 1000) + data.expires_in,
        user_id: claims.sub,
        email: claims.email ?? '',
    };
}

async function validSession(): Promise<Session | null> {
    const s = loadSession();
    if (!s) return null;
    if (s.expires_at - 60 > Date.now() / 1000) return s;
    try {
        const fresh = await authRequest({ refresh_token: s.refresh_token }, 'refresh_token');
        saveSession(fresh);
        return fresh;
    } catch {
        saveSession(null);
        return null;
    }
}

async function api(path: string, init: RequestInit = {}, session: Session): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('apikey', SUPABASE_KEY);
    headers.set('Authorization', `Bearer ${session.access_token}`);
    return fetch(`${SUPABASE_URL}${path}`, { ...init, headers });
}

const CYR: Record<string, string> = {
    а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm',
    н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch',
    ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
};

/**
 * Имя объекта в Storage: только латиница, цифры, «-», «_», «.».
 * Supabase отклоняет ключи с кириллицей (400 InvalidKey), поэтому кириллица переводится в латиницу.
 * Исходное имя файла сохраняется в таблице files и показывается пользователю.
 */
function storageKeyName(name: string): string {
    const dot = name.lastIndexOf('.');
    const ext = dot > 0 && /^\.[A-Za-z0-9]{1,8}$/.test(name.slice(dot)) ? name.slice(dot).toLowerCase() : '';
    const base = (dot > 0 && ext ? name.slice(0, dot) : name).toLowerCase();
    const slug = [...base]
        .map((ch) => (CYR[ch] !== undefined ? CYR[ch] : ch))
        .join('')
        .replace(/[^a-z0-9]+/g, '_')
        .replace(/^_+|_+$/g, '')
        .slice(0, 80) || 'file';
    return slug + ext;
}

/** Роль пользователя: 'admin' может менять файлы, 'viewer' только смотреть. Без записи в таблице roles — viewer. */
export async function getRole(session: Session): Promise<'admin' | 'viewer'> {
    const res = await api(`/rest/v1/roles?select=role&user_id=eq.${session.user_id}`, {}, session);
    if (!res.ok) return 'viewer';
    const rows: { role: string }[] = await res.json();
    return rows[0]?.role === 'admin' ? 'admin' : 'viewer';
}

export async function listFiles(session: Session): Promise<FileRow[]> {
    const res = await api('/rest/v1/files?select=id,name,path,size,created_at&order=created_at.desc', {}, session);
    if (!res.ok) throw new Error(`Список не загрузился (${res.status})`);
    return res.json();
}

export async function uploadFile(session: Session, file: File): Promise<void> {
    const path = `${session.user_id}/${Date.now()}-${storageKeyName(file.name)}`;
    const up = await api(
        `/storage/v1/object/${BUCKET}/${path}`,
        { method: 'POST', headers: { 'Content-Type': file.type || 'application/octet-stream', 'x-upsert': 'false' }, body: file },
        session,
    );
    if (!up.ok) throw new Error(`Загрузка «${file.name}» не удалась (${up.status})`);
    const row = await api(
        '/rest/v1/files',
        {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
            body: JSON.stringify({ name: file.name, path, size: file.size }),
        },
        session,
    );
    if (!row.ok) throw new Error(`Запись о файле не сохранилась (${row.status})`);
}

export async function downloadFile(session: Session, row: FileRow): Promise<File> {
    const res = await api(`/storage/v1/object/authenticated/${BUCKET}/${row.path}`, {}, session);
    if (!res.ok) throw new Error(`Файл «${row.name}» не открылся (${res.status})`);
    const blob = await res.blob();
    return new File([blob], row.name, { type: blob.type });
}

export async function deleteFile(session: Session, row: FileRow): Promise<void> {
    await api(`/storage/v1/object/${BUCKET}/${row.path}`, { method: 'DELETE' }, session);
    await api(`/rest/v1/files?id=eq.${row.id}`, { method: 'DELETE' }, session);
}

/**
 * Подключает кнопку «Облако» в верхней панели. onOpen получает выбранные файлы для просмотра.
 */
export function initCloud(onOpen: (files: File[]) => void): void {
    const anchor = document.getElementById('btn-url');
    if (!anchor || document.getElementById('btn-cloud')) return;

    const btn = document.createElement('button');
    btn.id = 'btn-cloud';
    btn.type = 'button';
    btn.className = 'btn';
    btn.textContent = 'Облако';
    anchor.after(btn);

    const overlay = document.createElement('div');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(2,6,23,0.7);display:none;align-items:center;justify-content:center;z-index:100;';
    const panel = document.createElement('div');
    panel.style.cssText = 'width:min(680px,94vw);max-height:86vh;overflow:auto;background:#0f172a;border:1px solid #334155;border-radius:10px;padding:18px;color:#e2e8f0;font-size:14px;';
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    const close = () => { overlay.style.display = 'none'; };
    overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });

    const head = (title: string) => {
        const h = document.createElement('div');
        h.style.cssText = 'display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;';
        h.innerHTML = `<b style="font-size:16px">${title}</b>`;
        const x = document.createElement('button');
        x.textContent = '✕';
        x.className = 'btn btn-ghost';
        x.onclick = close;
        h.appendChild(x);
        return h;
    };

    const input = (type: string, placeholder: string) => {
        const i = document.createElement('input');
        i.type = type;
        i.placeholder = placeholder;
        i.style.cssText = 'width:100%;padding:8px 10px;margin:4px 0;background:#1e293b;border:1px solid #475569;border-radius:6px;color:#e2e8f0;';
        return i;
    };

    const renderLogin = (message = '') => {
        panel.innerHTML = '';
        panel.appendChild(head('Вход в облако'));
        const email = input('email', 'Email');
        const pass = input('password', 'Пароль');
        const err = document.createElement('div');
        err.style.cssText = 'color:#fca5a5;min-height:18px;margin:6px 0;';
        err.textContent = message;
        const go = document.createElement('button');
        go.className = 'btn btn-primary';
        go.textContent = 'Войти';
        go.onclick = async () => {
            go.disabled = true;
            try {
                const s = await authRequest({ email: email.value.trim(), password: pass.value }, 'password');
                saveSession(s);
                await renderFiles();
            } catch (e) {
                err.textContent = (e as Error).message;
            } finally {
                go.disabled = false;
            }
        };
        panel.append(email, pass, err, go);
    };

    const renderFiles = async () => {
        const session = await validSession();
        if (!session) return renderLogin();
        panel.innerHTML = '';
        const role = await getRole(session);
        const canEdit = role === 'admin';
        panel.appendChild(head(`Файлы · ${session.email}${canEdit ? '' : ' (только просмотр)'}`));

        const bar = document.createElement('div');
        bar.style.cssText = 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px;';
        const upload = document.createElement('input');
        upload.type = 'file';
        upload.multiple = true;
        upload.style.display = 'none';
        const pick = document.createElement('button');
        pick.className = 'btn btn-primary';
        pick.textContent = 'Загрузить файлы';
        pick.onclick = () => upload.click();
        const openSel = document.createElement('button');
        openSel.className = 'btn';
        openSel.textContent = 'Открыть выбранные';
        const logout = document.createElement('button');
        logout.className = 'btn btn-ghost';
        logout.textContent = 'Выйти';
        logout.onclick = () => { saveSession(null); renderLogin(); };
        if (canEdit) bar.append(pick);
        bar.append(openSel, logout, upload);
        panel.appendChild(bar);

        const status = document.createElement('div');
        status.style.cssText = 'color:#94a3b8;min-height:18px;margin-bottom:8px;';
        panel.appendChild(status);

        const list = document.createElement('div');
        panel.appendChild(list);

        const checks = new Map<string, { cb: HTMLInputElement; row: FileRow }>();
        const reload = async () => {
            list.innerHTML = '';
            checks.clear();
            status.textContent = 'Загрузка списка…';
            try {
                const rows = await listFiles(session);
                status.textContent = rows.length ? '' : 'Файлов пока нет. Нажмите «Загрузить файлы».';
                for (const row of rows) {
                    const line = document.createElement('label');
                    line.style.cssText = 'display:flex;align-items:center;gap:10px;padding:8px;border-bottom:1px solid #1e293b;cursor:pointer;';
                    const cb = document.createElement('input');
                    cb.type = 'checkbox';
                    const name = document.createElement('span');
                    name.style.flex = '1';
                    name.textContent = row.name;
                    const meta = document.createElement('span');
                    meta.style.cssText = 'color:#64748b;font-size:12px;';
                    meta.textContent = row.size ? `${Math.round(row.size / 1024)} КБ` : '';
                    const del = document.createElement('button');
                    del.className = 'btn btn-ghost';
                    del.textContent = 'Удалить';
                    del.style.display = canEdit ? '' : 'none';
                    del.onclick = async (e) => {
                        e.preventDefault();
                        if (!confirm(`Удалить «${row.name}»?`)) return;
                        await deleteFile(session, row);
                        await reload();
                    };
                    line.append(cb, name, meta, del);
                    list.appendChild(line);
                    checks.set(row.id, { cb, row });
                }
            } catch (e) {
                status.textContent = (e as Error).message;
            }
        };

        upload.onchange = async () => {
            const files = Array.from(upload.files ?? []);
            for (const f of files) {
                status.textContent = `Загрузка «${f.name}»…`;
                try {
                    await uploadFile(session, f);
                } catch (e) {
                    status.textContent = (e as Error).message;
                    return;
                }
            }
            upload.value = '';
            await reload();
        };

        openSel.onclick = async () => {
            const chosen = Array.from(checks.values()).filter((c) => c.cb.checked).map((c) => c.row);
            if (!chosen.length) { status.textContent = 'Отметьте файлы галочкой.'; return; }
            status.textContent = 'Загрузка файлов для просмотра…';
            try {
                const files: File[] = [];
                for (const row of chosen) files.push(await downloadFile(session, row));
                close();
                onOpen(files);
            } catch (e) {
                status.textContent = (e as Error).message;
            }
        };

        await reload();
    };

    btn.onclick = async () => {
        overlay.style.display = 'flex';
        await renderFiles();
    };
}
