/** One saved string (e.g. a `localStorage` key); seam for tests */
export interface KeyValueHost { get(): string | null; set(v: string): void }

/** `localStorage[key]`; a blocked storage (some iframes) reads as unset and drops writes */
export const browserKeyValue = (key: string): KeyValueHost => ({
    get: () => { try { return localStorage.getItem(key) } catch { return null } },
    set: v => { try { localStorage.setItem(key, v) } catch { /* storage may be blocked in iframes */ } },
});
