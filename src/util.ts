
export function internal_sleep(ms: number) {
    return new Promise((resolve, reject) => {
        setTimeout(resolve, ms);
    })
}

/** Wait after `failures` failures in a row: doubles from 1 s up to `max` ms */
export const backoffDelay = (failures: number, max = 60_000) => Math.min(1000 * 2 ** (failures - 1), max);

export interface RetryOptions {
    /** Most calls, the first included */
    attempts: number;
    /** Wait (ms) before the next call after `failures` failures in a row (default `backoffDelay`) */
    delay?: (failures: number) => number;
    /** Sees each failure; `retryIn` is the wait before the next call, undefined after the last */
    onError?: (error: any, retryIn: number | undefined) => void;
    /** Stops retrying once aborted */
    signal?: AbortSignal;
}

/** Call `fn` until it resolves, at most `attempts` times. Resolves to whether it did; never rejects */
export async function retrying(fn: () => Promise<unknown>, { attempts, delay = backoffDelay, onError, signal }: RetryOptions): Promise<boolean> {
    for (let failures = 1; !signal?.aborted; failures++) {
        try {
            await fn();
            return true;
        } catch (err) {
            const retryIn = failures < attempts ? delay(failures) : undefined;
            onError?.(err, retryIn);
            if (retryIn === undefined) break;
            await new Promise<void>(resolve => {
                const done = () => { clearTimeout(timer); signal?.removeEventListener("abort", done); resolve() };
                const timer = setTimeout(done, retryIn);
                signal?.addEventListener("abort", done);
            });
        }
    }
    return false;
}

export function cacheOn<T>(store: Record<string, T>, key: string, compute: () => T): T {
    if (store?.[key]) return store[key];
    const value = compute();
    if (store) store[key] = value;
    return value;
}

export function getOrMakeMapEntry<K extends object, V>(map: Map<K, V> | WeakMap<K, V>, key: K, builder: () => V) {
    if (!map.has(key)) {
        map.set(key, builder());
    }
    return map.get(key);
}
