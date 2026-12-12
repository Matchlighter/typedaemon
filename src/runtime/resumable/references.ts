/**
 * Live objects (eg Home Assistant entities from a plugin's store) that a `@resumable`'s saved state keeps as a
 * reference instead of as data, and looks up again when it resumes. Plugins register the kinds they own.
 */
export interface ReferenceType<R = unknown> {
    /** The JSON-serializable reference for `value`, or `undefined` if `value` isn't one of this kind */
    identify(value: object): R | undefined;
    /** The live object `ref` stands for now. Throw if it is gone: the resume fails and is retried at the next start */
    resolve(ref: R): object;
}

/** A saved reference: which `ReferenceType` made it, and its reference */
export interface SavedReference {
    kind: string;
    ref: unknown;
}

const REFERENCE_TYPES = new Map<string, ReferenceType<any>>();

/** Register a kind of reference under `kind`, the name saved with each of its references */
export function defineReferenceType<R>(kind: string, type: ReferenceType<R>) {
    if (REFERENCE_TYPES.has(kind)) throw new Error(`Reference type '${kind}' is already defined`);
    REFERENCE_TYPES.set(kind, type);
}

/** The saved form of `value` if a registered `ReferenceType` claims it */
export function saveReference(value: object): SavedReference | undefined {
    for (const [kind, type] of REFERENCE_TYPES) {
        const ref = type.identify(value);
        if (ref !== undefined) return { kind, ref };
    }
    return undefined;
}

export function resolveReference({ kind, ref }: SavedReference): object {
    const type = REFERENCE_TYPES.get(kind);
    if (!type) throw new Error(`Can't resume a reference of unknown kind '${kind}' (is its plugin configured?)`);
    return type.resolve(ref);
}
