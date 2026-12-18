/**
 * Диалог ввода ключей Autodesk APS. Ключи сохраняются только в localStorage этого браузера.
 * Возвращает null, если пользователь отказался.
 */
import { type ApsCredentials, saveApsCredentials } from '../lib/aps';

export function askApsCredentials(reason?: string): Promise<ApsCredentials | null> {
    return new Promise((resolve) => {
        const overlay = document.createElement('div');
        overlay.setAttribute('role', 'dialog');
        overlay.style.cssText =
            'position:fixed;inset:0;z-index:10000;background:rgba(5,8,14,.72);display:flex;align-items:center;justify-content:center;padding:16px;font-family:system-ui,sans-serif;';

        const card = document.createElement('div');
        card.style.cssText =
            'background:#111827;color:#e5e7eb;border:1px solid #374151;border-radius:12px;max-width:480px;width:100%;padding:20px;box-sizing:border-box;line-height:1.45;';

        const title = document.createElement('h3');
        title.textContent = 'Открыть деталь Inventor в 3D';
        title.style.cssText = 'margin:0 0 10px;font-size:18px;';

        const text = document.createElement('p');
        text.style.cssText = 'margin:0 0 12px;font-size:14px;color:#cbd5e1;';
        text.textContent =
            (reason ? `${reason} ` : '') +
            'Для 3D-вида файл отправляется на сервер Autodesk (Platform Services) и переводится в STEP. После перевода временные данные удаляются. Ключи приложения APS понадобятся один раз: они сохранятся только в этом браузере.';

        const hint = document.createElement('p');
        hint.style.cssText = 'margin:0 0 14px;font-size:13px;color:#94a3b8;';
        hint.innerHTML =
            'Ключи создаются бесплатно: <b>aps.autodesk.com</b> → Create App → Web App. Скопируйте Client ID и Client Secret из этого приложения.';

        const form = document.createElement('form');
        form.style.cssText = 'display:flex;flex-direction:column;gap:10px;';

        const makeInput = (label: string, type: string) => {
            const wrap = document.createElement('label');
            wrap.style.cssText = 'display:flex;flex-direction:column;gap:4px;font-size:13px;color:#cbd5e1;';
            wrap.textContent = label;
            const input = document.createElement('input');
            input.type = type;
            input.required = true;
            input.autocomplete = 'off';
            input.spellcheck = false;
            input.style.cssText =
                'background:#0b1220;color:#f9fafb;border:1px solid #374151;border-radius:8px;padding:9px 10px;font:inherit;font-family:ui-monospace,monospace;font-size:13px;';
            wrap.appendChild(input);
            form.appendChild(wrap);
            return input;
        };
        const idInput = makeInput('Client ID', 'text');
        const secretInput = makeInput('Client Secret', 'password');

        const error = document.createElement('div');
        error.style.cssText = 'color:#fca5a5;font-size:13px;min-height:0;';

        const buttons = document.createElement('div');
        buttons.style.cssText = 'display:flex;gap:10px;justify-content:flex-end;margin-top:6px;';

        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.textContent = 'Отмена';
        cancel.style.cssText = 'background:transparent;color:#cbd5e1;border:1px solid #374151;border-radius:8px;padding:9px 14px;cursor:pointer;font:inherit;';

        const submit = document.createElement('button');
        submit.type = 'submit';
        submit.textContent = 'Сохранить и открыть';
        submit.style.cssText = 'background:#2563eb;color:#fff;border:0;border-radius:8px;padding:9px 14px;cursor:pointer;font:inherit;font-weight:600;';

        buttons.append(cancel, submit);
        form.append(error, buttons);
        card.append(title, text, hint, form);
        overlay.appendChild(card);
        document.body.appendChild(overlay);
        idInput.focus();

        const close = (result: ApsCredentials | null) => {
            document.removeEventListener('keydown', onKey);
            overlay.remove();
            resolve(result);
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') close(null);
        };
        document.addEventListener('keydown', onKey);
        cancel.addEventListener('click', () => close(null));
        form.addEventListener('submit', (event) => {
            event.preventDefault();
            const clientId = idInput.value.trim();
            const clientSecret = secretInput.value.trim();
            if (!/^[A-Za-z0-9]{8,}$/.test(clientId) || clientSecret.length < 8) {
                error.textContent = 'Проверьте Client ID и Client Secret: они скопированы не полностью.';
                return;
            }
            const creds = { clientId, clientSecret };
            saveApsCredentials(creds);
            close(creds);
        });
    });
}
