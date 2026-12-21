/** Ошибка открытия файла: заголовок и подсказка для пользователя. */
export class OpenError extends Error {
    hint?: string;
    constructor(message: string, hint?: string) {
        super(message);
        this.hint = hint;
    }
}
