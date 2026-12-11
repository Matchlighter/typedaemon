import { Deferred, compileApp, useResumableHarness } from "../../../test/helpers/resumable";
import { ResumableStore } from "../../runtime/resumable/resumable_store";

/** Gate keys follow evaluation order (any argument is ignored), so `values[i]` resolves the i-th gate reached */
let gates = 0;
const gate = (_?: any) => new Deferred("g" + gates++);

/** Results go to a sink outside the instance, so they're visible after a suspend/resume swaps instances */
const sink: { v?: any } = {};

const build = (members: string) => {
    const { W } = compileApp(`
import { resumable } from "typedaemon";
export class W {
get out() { return sink.v; }
set out(v) { sink.v = v; }
${members}
}`, { Deferred, gate, sink });
    return W;
};

const tick = () => new Promise(r => setImmediate(r));

/**
 * Each case is a `@resumable async m()` body that awaits `gate(0)`, `gate(1)`, ... in order and ends with `this.out = ...`.
 * `values[i]` resolves the i-th gate reached. Every case runs straight through, and again with a full suspend/resume at each gate.
 */
type Case = {
    name: string; body: string; values?: any[]; expected: any;
    /** The method's parameter list, and the args it is called with */
    params?: string; args?: any[];
    /**
     * Legitimately can't be persisted at some await (eg. a closure held in a local): the suspend variant instead expects the
     *   shutdown there to give up on the method (not persisted) and report why, matching this.
     */
    suspendFails?: RegExp;
};

const cases: Case[] = [
    // --- loops containing await (td-20n) ---
    {
        name: "for-of with await in body",
        body: `const r = []; for (const x of [1, 2]) { r.push(x + await gate(x - 1)); } this.out = r;`,
        values: [10, 20], expected: [11, 22],
    },
    {
        name: "for-of with await in iterable expression",
        body: `const r = []; for (const x of await gate(0)) r.push(x); this.out = r;`,
        values: [[1, 2, 3]], expected: [1, 2, 3],
    },
    {
        name: "for-of destructured left with await",
        body: `const r = []; let i = 0; for (const [a, b] of [[1, 2], [3, 4]]) { r.push(a + b + await gate(i++)); } this.out = r;`,
        values: [100, 200], expected: [103, 207],
    },
    {
        name: "for-of with existing-variable left",
        body: `let x; const r = []; for (x of [1, 2]) { r.push(x * await gate(x - 1)); } this.out = [r, x];`,
        values: [10, 10], expected: [[10, 20], 2],
    },
    {
        name: "for-of break/continue",
        body: `const r = []; let i = 0; for (const x of [1, 2, 3, 4]) { if (x == 2) continue; if (x == 4) break; r.push(await gate(i++)); } this.out = r;`,
        values: ["a", "b"], expected: ["a", "b"],
    },
    {
        name: "for-of over a Map and a string (non-array iterables)",
        body: `const r = []; let i = 0; for (const [k, v] of new Map([["a", 1]])) r.push(k + v + await gate(i++)); for (const c of "xy") r.push(c + await gate(i++)); this.out = r;`,
        values: ["!", "1", "2"], expected: ["a1!", "x1", "y2"],
    },
    {
        name: "for-of closure captures per-iteration binding",
        suspendFails: /state\.fs\[0\] is a function/,
        // Closures held in state across the suspend
        body: `const fs = []; let i = 0; for (const x of [1, 2, 3]) { await gate(i++); fs.push(() => x); } this.out = fs.map(f => f());`,
        values: [0, 0, 0], expected: [1, 2, 3],
    },
    {
        name: "classic for-let closure captures per-iteration copy",
        suspendFails: /state\.fs\[0\] is a function/,
        // Closures held in state across the suspend
        body: `const fs = []; for (let i = 0; i < 3; i++) { await gate(i); fs.push(() => i); } this.out = fs.map(f => f());`,
        values: [0, 0, 0], expected: [0, 1, 2],
    },
    {
        name: "classic for-let closure mutation carries into next iteration",
        suspendFails: /state\.bump is a function/,
        // Closures held in state across the suspend
        // Per-iteration copy happens before the update, so a closure's write is seen by the update and the next iteration
        body: `const r = []; for (let i = 0; i < 4; i++) { await gate(i); const bump = () => { i++; }; bump(); r.push(i); } this.out = r;`,
        values: [0, 0], expected: [1, 3],
    },
    {
        name: "let in loop body captured per iteration",
        suspendFails: /state\.fs\[0\] is a function/,
        // Closures held in state across the suspend
        body: `const fs = []; let n = 0; while (n < 3) { const y = n * 10; n++; await gate(n - 1); fs.push(() => y); } this.out = fs.map(f => f());`,
        values: [0, 0, 0], expected: [0, 10, 20],
    },
    {
        name: "closure mutates captured loop binding, seen by loop body",
        suspendFails: /state\.inc is a function/,
        // Closures held in state across the suspend
        body: `const r = []; for (const x of [1, 2]) { let c = x; await gate(x - 1); const inc = () => { c += 10; }; inc(); r.push(c); } this.out = r;`,
        values: [0, 0], expected: [11, 12],
    },
    {
        name: "nested loops: closure captures both levels",
        suspendFails: /state\.fs\[0\] is a function/,
        // Closures held in state across the suspend
        body: `const fs = []; let i = 0; for (const a of [1, 2]) { for (let b = 0; b < 2; b++) { await gate(i++); fs.push(() => a * 10 + b); } } this.out = fs.map(f => f());`,
        values: [0, 0, 0, 0], expected: [10, 11, 20, 21],
    },
    {
        name: "function declaration in loop body captures per iteration",
        suspendFails: /state\.f is a function/,
        // Closures held in state across the suspend
        body: `const fs = []; for (const x of [1, 2]) { await gate(x - 1); function f() { return x; } fs.push(f); } this.out = fs.map(f => f());`,
        values: [0, 0], expected: [1, 2],
    },
    // --- per-iteration captures by methods, switch-scoped bindings and catch params (td-2vi) ---
    {
        name: "object method captures per-iteration binding",
        suspendFails: /state\.fs\[0\]\.get is a function/,
        body: `const fs = []; for (const x of [1, 2]) { await gate(x - 1); fs.push({ get() { return x; } }); } this.out = fs.map(o => o.get());`,
        values: [0, 0], expected: [1, 2],
    },
    {
        name: "object getter captures per-iteration binding",
        // (Nothing held across the await: the persister would snapshot the getters)
        body: `await gate(0); const fs = []; for (let i = 0; i < 2; i++) { fs.push({ get v() { return i; } }); } this.out = fs.map(o => o.v);`,
        values: [0], expected: [0, 1],
    },
    {
        name: "object method and arrow property capture the same iteration's binding",
        suspendFails: /state\.os\[0\]\.inc is a function/,
        body: `const os = []; for (const x of [1, 2]) { let c = x; await gate(x - 1); os.push({ inc() { c += 10; return this; }, get: () => c }); } this.out = os.map(o => o.inc().get());`,
        values: [0, 0], expected: [11, 12],
    },
    {
        name: "class expression method captures per-iteration binding",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const x of [1, 2]) { await gate(x - 1); fs.push(class { m() { return x; } }); } this.out = fs.map(C => new C().m());`,
        values: [0, 0], expected: [1, 2],
    },
    {
        name: "class declaration method captures per-iteration binding",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const x of [1, 2]) { await gate(x - 1); class C { static s() { return x; } } fs.push(C); } this.out = fs.map(C => C.s());`,
        values: [0, 0], expected: [1, 2],
    },
    {
        name: "class field initializer captures per-iteration binding",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const x of [1, 2]) { await gate(x - 1); fs.push(class { v = x; }); } this.out = fs.map(C => new C().v);`,
        values: [0, 0], expected: [1, 2],
    },
    {
        name: "switch-scoped let in loop captured per iteration",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const k of [1, 2]) { await gate(k - 1); switch (k) { case 1: case 2: let y = k * 10; fs.push(() => y); } } this.out = fs.map(f => f());`,
        values: [0, 0], expected: [10, 20],
    },
    {
        name: "switch-scoped let: switch as loop body, labeled, assigned in another case",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const k of [1, 2, 3]) s: switch (k) { case 1: let y = k; fs.push(() => y); break s; default: y = k * 10; fs.push(() => y); } await gate(0); this.out = fs.map(f => f());`,
        values: [0], expected: [1, 20, 30],
    },
    {
        name: "function declaration in switch case in loop captures per iteration",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const x of [1, 2]) { await gate(x - 1); switch (x) { default: fs.push(f); function f() { return x; } } } this.out = fs.map(f => f());`,
        values: [0, 0], expected: [1, 2],
    },
    {
        name: "catch param in loop captured per iteration (await in try)",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const x of [1, 2]) { try { await gate(x - 1); throw x; } catch (e) { fs.push(() => e); } } this.out = fs.map(f => f());`,
        values: [0, 0], expected: [1, 2],
    },
    {
        name: "destructured catch param in loop captured per iteration (await in catch)",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const x of [1, 2]) { try { throw { v: x }; } catch ({ v }) { await gate(x - 1); fs.push(() => v); } } this.out = fs.map(f => f());`,
        values: [0, 0], expected: [1, 2],
    },
    {
        name: "closure mutates captured catch param, seen by catch body",
        suspendFails: /state\.inc is a function/,
        body: `const r = []; for (const x of [1, 2]) { try { await gate(x - 1); throw x; } catch (e) { const inc = () => { e += 10; }; inc(); r.push(e); } } this.out = r;`,
        values: [0, 0], expected: [11, 12],
    },
    {
        name: "catch param in loop captured per iteration (no await in try)",
        suspendFails: /state\.fs\[0\] is a function/,
        body: `const fs = []; for (const x of [1, 2]) { try { throw x; } catch (e) { fs.push(() => e); } await gate(x - 1); } this.out = fs.map(f => f());`,
        values: [0, 0], expected: [1, 2],
    },
    {
        name: "per-iteration envs (method, switch let, catch param) persist across a suspend",
        // No closure held across the awaits: only the envs' values
        body: `const r = []; for (const x of [1, 2]) { r.push({ m() { return x; } }.m()); switch (x) { default: let y = x * 10; r.push((() => y)()); try { throw x * 100; } catch (e) { r.push((() => e)()); await gate(x - 1); r.push(x + y + e); } } } this.out = r;`,
        values: [0, 0], expected: [1, 10, 100, 111, 2, 20, 200, 222],
    },
    {
        name: "nested for-of with labeled continue",
        body: `const r = []; let i = 0; outer: for (const a of [1, 2]) { for (const b of [1, 2]) { if (b == 2) continue outer; r.push(a * 10 + b + await gate(i++)); } } this.out = r;`,
        values: [0, 0], expected: [11, 21],
    },
    {
        name: "for-of return from inside loop",
        body: `for (const x of [1, 2, 3]) { if (await gate(x - 1)) { this.out = x; return; } } this.out = "none";`,
        values: [false, true], expected: 2,
    },
    {
        name: "for-in with await in body",
        body: `const r = []; let i = 0; for (const k in { a: 1, b: 2 }) r.push(k + await gate(i++)); this.out = r;`,
        values: [1, 2], expected: ["a1", "b2"],
    },
    {
        name: "for-in with await in object expression",
        body: `const r = []; for (const k in await gate(0)) r.push(k); this.out = r;`,
        values: [{ p: 1, q: 2 }], expected: ["p", "q"],
    },
    {
        name: "for-in break",
        body: `const r = []; let i = 0; for (var k in { a: 1, b: 2, c: 3 }) { r.push(await gate(i++)); if (k == "b") break; } this.out = [r, k];`,
        values: [1, 2], expected: [[1, 2], "b"],
    },
    {
        name: "for-await-of over array of Deferreds",
        // Holds the not-yet-awaited gate(1) (in a temporary) across a suspend: persisted as a dependency
        body: `const r = []; for await (const x of [gate(0), gate(1)]) r.push(x); this.out = r;`,
        values: [1, 2], expected: [1, 2],
    },
    {
        name: "created-but-not-yet-awaited promise held across an await",
        // g0 (held in `p`) is still pending at the first suspend and settled at the second; both persisted as dependencies
        body: `const p = gate(); const q = { p }; const a = await gate(); this.out = [a, await p, q.p === p];`,
        values: ["p", "a"], expected: ["a", "p", true],
    },
    {
        name: "classic for with await in init, test, update and body",
        body: `const r = []; let n = 1; for (let i = await gate(0); i < await gate(n++); i += await gate(n++)) { r.push(i); n++; } this.out = r;`,
        values: [0, 2, 1, 2, 1, 2], expected: [0, 1],
    },
    {
        name: "while with await in condition",
        body: `let n = 0; let i = 0; while (await gate(i++)) n++; this.out = n;`,
        values: [1, 1, 0], expected: 2,
    },
    {
        name: "do-while with await in body and condition",
        body: `let n = 0; let i = 0; do { n += await gate(i++); } while (await gate(i++) > 0); this.out = n;`,
        values: [1, 1, 2, 0], expected: 3,
    },
    {
        name: "labeled block break",
        body: `lbl: { if (await gate(0)) break lbl; this.out = "no"; return; } this.out = "yes";`,
        values: [true], expected: "yes",
    },

    // --- try / catch / finally ---
    {
        name: "optional catch binding",
        body: `try { await gate(0); throw new Error("x"); } catch { this.out = "caught"; }`,
        values: [1], expected: "caught",
    },
    {
        name: "optional catch binding with await inside catch",
        body: `try { throw new Error("x"); } catch { this.out = await gate(0); }`,
        values: ["c"], expected: "c",
    },
    {
        name: "optional catch binding + finally",
        body: `const r = []; try { await gate(0); throw 1; } catch { r.push("c"); } finally { r.push(await gate(1)); } this.out = r;`,
        values: [0, "f"], expected: ["c", "f"],
    },
    {
        name: "catch binding used after await in catch",
        body: `try { await gate(0); throw new Error("boom"); } catch (e) { await gate(1); this.out = e.message; }`,
        values: [0, 0], expected: "boom",
    },
    {
        name: "destructured catch binding",
        body: `try { await gate(0); throw { code: 7, info: [1] }; } catch ({ code, info: [i] }) { this.out = [code, i, await gate(1)]; }`,
        values: [0, "z"], expected: [7, 1, "z"],
    },
    {
        name: "catch param shadows an outer hoisted var",
        body: `const e = await gate(0); try { throw 1; } catch (e) { await gate(1); this.out = [e]; return; }`,
        values: ["outer", 0], expected: [1],
    },
    {
        name: "finally runs on return",
        body: `const r = []; try { await gate(0); r.push("t"); return; } finally { r.push(await gate(1)); this.out = r; }`,
        values: [0, "f"], expected: ["t", "f"],
    },
    {
        name: "finally overrides with its own return",
        body: `try { await gate(0); throw 1; } finally { this.out = "f"; return; }`,
        values: [0], expected: "f",
    },
    {
        name: "break out of try/finally in loop",
        body: `const r = []; let i = 0; for (const x of [1, 2, 3]) { try { if (x == 2) break; r.push(await gate(i++)); } finally { r.push("f" + x); } } this.out = r;`,
        values: ["a"], expected: ["a", "f1", "f2"],
    },
    {
        name: "continue through finally",
        body: `const r = []; let i = 0; for (const x of [1, 2]) { try { if (x == 1) continue; r.push(await gate(i++)); } finally { r.push("f" + x); } } this.out = r;`,
        values: ["a"], expected: ["f1", "a", "f2"],
    },
    {
        name: "nested try rethrow to outer catch",
        body: `try { try { await gate(0); throw new Error("in"); } catch (e) { await gate(1); throw new Error("re:" + e.message); } } catch (e2) { this.out = e2.message; }`,
        values: [0, 0], expected: "re:in",
    },
    {
        name: "try in loop, throw on some iterations",
        body: `const r = []; let i = 0; for (const x of [1, 2, 3]) { try { if (await gate(i++)) throw x; r.push("ok" + x); } catch (e) { r.push("err" + e); } } this.out = r;`,
        values: [0, 1, 0], expected: ["ok1", "err2", "ok3"],
    },
    // --- switch ---
    {
        name: "switch with await in discriminant, case test, and body",
        body: `switch (await gate(0)) { case await gate(1): this.out = "a"; break; case 2: this.out = await gate(2); break; default: this.out = "d"; }`,
        values: [2, 1, "two"], expected: "two",
    },
    {
        name: "switch fallthrough with await",
        body: `const r = []; switch (1) { case 1: r.push(await gate(0)); case 2: r.push(await gate(1)); break; case 3: r.push("no"); } this.out = r;`,
        values: ["a", "b"], expected: ["a", "b"],
    },
    {
        name: "switch default in middle",
        body: `switch (5) { case 1: this.out = 1; break; default: this.out = await gate(0); break; case 2: this.out = 2; } `,
        values: ["dflt"], expected: "dflt",
    },
    {
        name: "continue inside switch inside loop",
        body: `const r = []; let i = 0; for (const x of [1, 2, 3]) { switch (x) { case 2: continue; default: r.push(await gate(i++)); } } this.out = r;`,
        values: ["a", "b"], expected: ["a", "b"],
    },

    // --- expressions containing await ---
    {
        name: "await in call arguments and callee",
        suspendFails: /state\.f is a function/,
        body: `const f = (a, b) => a - b; this.out = f(await gate(0), await gate(1));`,
        values: [5, 2], expected: 3,
    },
    {
        name: "await in method receiver and args",
        body: `this.out = (await gate(0)).concat(await gate(1));`,
        values: [[1], [2]], expected: [1, 2],
    },
    {
        name: "await in new expression",
        body: `this.out = new Array(await gate(0)).length;`,
        values: [3], expected: 3,
    },
    {
        name: "param reassigned in later args after being read as receiver",
        // A reassigned param isn't a constant binding, so its value as receiver is held before the args run
        body: `this.out = o.concat(await (o = [9], gate(0)));`,
        params: "o", args: [[1]], values: [2], expected: [1, 2],
    },
    {
        name: "global callee, receiver and tag read after an await (not held in a temporary)",
        body: `this.out = [Math.max(await gate(0), 1), String.raw\`a\${await gate(1)}\`, new Array(await gate(2)).length, parseInt(await gate(3))];`,
        values: [5, "x", 2, "7"], expected: [5, "ax", 2, 7],
    },
    {
        name: "await in short-circuit operators",
        body: `this.out = [(await gate(0)) && (await gate(1)), (await gate(2)) || (await gate(3)), (await gate(4)) ?? (await gate(5))];`,
        values: [1, "a", 0, "b", null, "c"], expected: ["a", "b", "c"],
    },
    {
        name: "short-circuit skips awaits",
        body: `let n = 0; const r = (n && await gate(0)) || (await gate(0)); this.out = r;`,
        values: ["x"], expected: "x",
    },
    {
        name: "?? short-circuits on non-nullish falsy left",
        body: `this.out = [(await gate(0)) ?? (await gate(9)), (await gate(1)) ?? "r", await gate(2)];`,
        values: [0, undefined, "z"], expected: [0, "r", "z"],
    },
    {
        name: "await in conditional branches",
        body: `this.out = (await gate(0)) ? await gate(1) : await gate(2);`,
        values: [0, "no"], expected: "no",
    },
    {
        name: "await in conditional (consequent branch)",
        body: `this.out = (await gate(0)) ? await gate(1) : await gate(2);`,
        values: [1, "yes"], expected: "yes",
    },
    {
        name: "await in array/object literal with spread",
        body: `this.out = { a: await gate(0), ...(await gate(1)), [await gate(2)]: 3, arr: [...(await gate(3)), await gate(4)] };`,
        values: [1, { b: 2 }, "k", [7], 8], expected: { a: 1, b: 2, k: 3, arr: [7, 8] },
    },
    {
        name: "await in spread call arguments",
        body: `const xs = [1]; this.out = [].concat(...xs, ...(await gate(0)), await gate(1));`,
        values: [[2, 3], 4], expected: [1, 2, 3, 4],
    },
    {
        name: "await in spread new arguments",
        body: `this.out = new Array(...(await gate(0)));`,
        values: [[5, 6]], expected: [5, 6],
    },
    {
        name: "computed object key evaluated before its awaited value",
        body: `this.out = { [await gate(0)]: await gate(1) };`,
        values: ["a", "b"], expected: { a: "b" },
    },
    {
        name: "await in template literal and tagged template",
        suspendFails: /state\.tag is a function/,
        // The local `tag` arrow is held in state across the awaits
        body: `const tag = (s, ...v) => s.join("|") + v.join(","); this.out = [\`a\${await gate(0)}b\${await gate(1)}\`, tag\`x\${await gate(2)}y\`];`,
        values: [1, 2, 3], expected: ["a1b2", "x|y3"],
    },
    {
        name: "tagged template keeps this, raw strings and template object identity",
        suspendFails: /state\.o\.t is a function/,
        // The tag and its receiver are functions/objects held in state across the await
        body: `const o = { p: "P", t(s, ...v) { return [this.p, s.raw[0], v[0], s]; } }; const a = o.t\`a\\n\${await gate(0)}\`; const b = o.t\`a\\n\${await gate(1)}\`; const r = []; for (const i of [2, 3]) r.push(o.t\`z\${await gate(i)}\`[3]); this.out = [a.slice(0, 3), b[2], a[3] !== b[3], r[0] === r[1], String.raw\`q\\n\${await gate(4)}\`];`,
        values: [1, 2, 0, 0, "x"], expected: [["P", "a\\n", 1], 2, true, true, "q\\nx"],
    },
    {
        name: "template literal converts each substitution before evaluating the next",
        suspendFails: /state\.o\.toString is a function/,
        body: `const r = []; const o = { toString() { r.push("s"); return "o"; } }; this.out = [\`\${o}-\${(r.push("e"), await gate(0))}\`, r];`,
        values: [1], expected: ["o-1", ["s", "e"]],
    },
    {
        name: "await in sequence, unary, binary",
        body: `this.out = [(await gate(0), await gate(1)), -(await gate(2)), typeof (await gate(3)), (await gate(4)) + (await gate(5)), "k" in (await gate(6))];`,
        values: [0, 1, 2, "s", 3, 4, { k: 1 }], expected: [1, -2, "string", 7, true],
    },
    {
        name: "await in compound / logical assignment",
        body: `let a = 1; a += await gate(0); const o = { n: null, m: 2 }; o.n ??= await gate(1); o.m &&= await gate(2); o["k"] = await gate(3); this.out = [a, o];`,
        values: [2, "N", "M", "K"], expected: [3, { n: "N", m: "M", k: "K" }],
    },
    {
        name: "await in computed member and optional chain",
        body: `const o = { a: { b: 2 } }; this.out = [o[await gate(0)].b, o?.[await gate(1)]?.b, (await gate(2))?.x?.y];`,
        values: ["a", "a", null], expected: [2, 2, undefined],
    },
    {
        name: "optional chain short-circuit skips later awaits",
        body: `const n = null; const o = { a: { b: 2 } }; this.out = [n?.a[await gate(9)].b.c, o?.a[await gate(0)], (o?.a).b, o.a?.["b"]?.toFixed(await gate(1)), n?.[await gate(9)], await gate(2)];`,
        values: ["b", 1, "z"], expected: [undefined, 2, 2, "2.0", undefined, "z"],
    },
    {
        name: "optional call with await keeps this and short-circuits",
        body: `const a = [1]; const n = null; this.out = [a?.concat(await gate(0)), n?.concat(await gate(9)), n?.x.concat(await gate(9)), a.nope?.(await gate(9)), (await gate(1))?.(1), (await gate(2))?.concat(await gate(3)), await gate(4)];`,
        values: [2, null, [7], 8, "z"], expected: [[1, 2], undefined, undefined, undefined, undefined, [7, 8], "z"],
    },
    {
        name: "optional call of a present callee with await argument",
        suspendFails: /state\.f is a function/,
        // The tested callee is a function held across the await
        body: `const f = (x) => x * 2; let g; const a = [1]; this.out = [f?.(await gate(0)), g?.(await gate(9)), a.concat?.(await gate(1)), await gate(2)];`,
        values: [3, 2, "z"], expected: [6, undefined, [1, 2], "z"],
    },
    {
        name: "update expression on hoisted var and member",
        body: `let i = await gate(0); const o = { n: 1 }; i++; ++o.n; o.n--; this.out = [i, o.n, i++ + ++i];`,
        values: [1], expected: [2, 1, 6],
    },
    {
        name: "await in if / else-if chains",
        body: `if (await gate(0)) this.out = 1; else if (await gate(1)) this.out = 2; else this.out = 3;`,
        values: [0, 0], expected: 3,
    },
    {
        name: "await in throw argument",
        body: `try { throw await gate(0); } catch (e) { this.out = e; }`,
        values: ["thrown"], expected: "thrown",
    },
    {
        name: "await in return argument",
        suspendFails: /APP\.m .*awaits a non-resumable Promise/,
        // Suspends while awaiting a pending plain-async inner promise, which can't be persisted
        body: `this.out = await (async () => (await gate(0)) + 1)();`,
        values: [1], expected: 2,
    },

    // --- declarations / scoping ---
    {
        name: "var hoisting across blocks",
        body: `if (await gate(0)) { var x = 1; } else { var y = 2; } this.out = [x, y];`,
        values: [true], expected: [1, undefined],
    },
    {
        name: "let shadowing in nested blocks",
        body: `let x = await gate(0); { let x = 2; await gate(1); this.out = [x]; } this.out.push(x);`,
        values: [1, 0], expected: [2, 1],
    },
    {
        name: "function declaration inside resumable fn",
        suspendFails: /state\.dbl is a function/,
        body: `const v = await gate(0); function dbl(n) { return n * 2; } this.out = dbl(v);`,
        values: [4], expected: 8,
    },
    {
        name: "arrow and nested async fn capture hoisted vars",
        suspendFails: /APP\.m .*awaits a non-resumable Promise/,
        // Suspends while awaiting a pending plain-async inner promise, which can't be persisted
        body: `let c = await gate(0); const inc = async () => { c += await gate(1); }; await inc(); this.out = c;`,
        values: [1, 2], expected: 3,
    },
    {
        name: "class declaration and expression inside body",
        body: `const v = await gate(0); class A { get v() { return v; } } const B = class extends A { m() { return this.v + 1; } }; this.out = new B().m();`,
        values: [1], expected: 2,
    },
    {
        name: "this and arguments preserved across awaits",
        body: `const a = arguments[0]; await gate(0); this.out = [a, arguments.length, this === this.self];`,
        args: [7, 8], values: [0], expected: [7, 2, true],
    },
];

describe("resumable transformer: emit", () => {
    const h = useResumableHarness();
    beforeEach(() => { sink.v = undefined; gates = 0; });

    const defaultTimeout = ResumableStore.SUSPEND_TIMEOUT_MS;
    // Cases that can't suspend would otherwise wait out the full timeout
    beforeAll(() => { ResumableStore.SUSPEND_TIMEOUT_MS = 50; });
    afterAll(() => { ResumableStore.SUSPEND_TIMEOUT_MS = defaultTimeout; });

    /** Marks a run whose method was given up on at a shutdown (see `Case.suspendFails`) */
    const NOT_PERSISTED = Symbol("not persisted");

    const runCase = async (c: Case, suspend: boolean) => {
        const W = build(`self = this;\n@resumable async m(${c.params ?? ""}) { ${c.body} }`);
        let w = new W();
        await h.boot({ APP: w });
        w.m(...(c.args ?? []));
        const values = c.values ?? [];
        for (let i = 0; i < values.length; i++) {
            await tick();
            if (suspend) {
                const persisted = await h.shutdown();
                if (h.lastSave.failed.length) {
                    expect(h.lastSave.failed.map(f => f.error.message)).toContainEqual(expect.stringMatching(c.suspendFails ?? /^$/));
                    expect((persisted ?? []).filter(s => s.type === "@resumable")).toEqual([]);
                    return NOT_PERSISTED;
                }
                w = new W();
                await h.boot({ APP: w });
                await tick();
            }
            Deferred.get("g" + i).resolve(values[i]);
        }
        await tick();
        return w.out;
    };

    describe.each([["straight through", false], ["suspend/resume at every await", true]])("%s", (_, suspend) => {
        for (const c of cases) {
            const fails = suspend && c.suspendFails;
            it(c.name + (fails ? " (can't be persisted: not resumed, reported)" : ""), async () => {
                expect(await runCase(c, suspend as boolean)).toEqual(fails ? NOT_PERSISTED : c.expected);
            });
        }
    });

    describe("rejections and errors", () => {
        it("awaited rejection caught by try/catch", async () => {
            const W = build(`@resumable async m() { try { await gate(0); } catch (e) { this.out = "rej:" + e; } }`);
            const w = new W();
            await h.boot({ APP: w });
            w.m();
            await tick();
            Deferred.get("g0").reject("no");
            await tick();
            expect(w.out).toBe("rej:no");
        });

        it("awaited rejection caught after suspend/resume", async () => {
            const W = build(`@resumable async m() { try { await gate(0); } catch { this.out = "rej"; } }`);
            let w = new W();
            await h.boot({ APP: w });
            w.m();
            await h.shutdown();
            w = new W();
            await h.boot({ APP: w });
            await tick();
            Deferred.get("g0").reject("no");
            await tick();
            expect(w.out).toBe("rej");
        });

        it("uncaught throw rejects the method promise", async () => {
            const W = build(`@resumable async m() { await gate(0); throw new Error("bad"); }`);
            const w = new W();
            await h.boot({ APP: w });
            const p = w.m();
            await tick();
            Deferred.get("g0").resolve(0);
            await expect(p).rejects.toThrow("bad");
        });

        it("synchronous throw before first await", async () => {
            const W = build(`@resumable async m() { throw new Error("early"); }`);
            const w = new W();
            await h.boot({ APP: w });
            await expect(w.m()).rejects.toThrow("early");
        });

        it("method with no await returns value", async () => {
            const W = build(`@resumable async m(a) { return a + 1; }`);
            const w = new W();
            await h.boot({ APP: w });
            expect(await w.m(1)).toBe(2);
        });

        it("return value of awaited result is propagated to caller", async () => {
            const W = build(`@resumable async m() { const v = await gate(0); return v * 2; }`);
            const w = new W();
            await h.boot({ APP: w });
            const p = w.m();
            await tick();
            Deferred.get("g0").resolve(4);
            await expect(p).resolves.toBe(8);
        });
    });

    describe("method shapes", () => {
        it("default param referencing earlier param", async () => {
            const W = build(`@resumable async m(a, b = a + 1) { await gate(0); this.out = [a, b]; }`);
            const w = new W();
            await h.boot({ APP: w });
            w.m(1);
            await tick();
            Deferred.get("g0").resolve(0);
            await tick();
            expect(w.out).toEqual([1, 2]);
        });

        it("param reassigned in later args after being read as callee", async () => {
            const W = build(`@resumable async m(f) { this.out = f(await (f = (x) => -x, gate(0))); }`);
            const w = new W();
            await h.boot({ APP: w });
            w.m((x) => x * 100);
            await tick();
            Deferred.get("g0").resolve(2);
            await tick();
            expect(w.out).toBe(200);
        });

        it("resumable calling another resumable", async () => {
            const W = build(`@resumable async m() { this.out = await this.other(await gate(0)); } @resumable async other(x) { return await gate(1) + x; }`);
            const w = new W();
            await h.boot({ APP: w });
            w.m();
            await tick();
            Deferred.get("g0").resolve(1);
            await tick();
            Deferred.get("g1").resolve(10);
            await tick();
            expect(w.out).toBe(11);
        });

        it("nested resumable call survives suspend/resume mid-callee", async () => {
            const W = build(`@resumable async m() { this.out = await this.other(1); } @resumable async other(x) { return (await gate(0)) + x; }`);
            let w = new W();
            await h.boot({ APP: w });
            w.m();
            await tick();
            await h.shutdown();
            w = new W();
            await h.boot({ APP: w });
            await tick();
            Deferred.get("g0").resolve(10);
            await tick();
            expect(w.out).toBe(11);
        });

        it("nested async object-literal method", async () => {
            const W = build(`@resumable async m() { const o = { async inner() { return await gate(0); } }; this.out = await o.inner(); }`);
            const w = new W();
            await h.boot({ APP: w });
            w.m();
            await tick();
            Deferred.get("g0").resolve(5);
            await tick();
            expect(w.out).toBe(5);
        });
    });
});
