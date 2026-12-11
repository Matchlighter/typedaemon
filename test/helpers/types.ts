/**
 * Register a type-level test. The body is never meaningfully executed - its assertions (`@ts-expect-error`, assignments)
 * are checked by `yarn test:types` (tsconfig.spec.json), since Vitest strips types without typechecking.
 *
 * Import units under test type-only (`import type` / `typeof import()`) plus `declare const`, to avoid runtime import cycles.
 */
export function typeTest(name: string, body: () => void) {
    it(name, () => {
        expect(body).toBeDefined();
    });
}
