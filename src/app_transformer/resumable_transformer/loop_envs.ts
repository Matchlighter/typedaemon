// @ts-nocheck
import type { NodePath } from "@babel/core";
import type { Binding } from "@babel/traverse";
import type * as types from "@babel/types";
import * as util from "./util";

/** A per-iteration env object (`_env`), holding the captured bindings declared by one loop block or head */
interface LoopEnv {
  /** Where a fresh env is made: a block (incl. a for-of/in body) or a for-of/in/classic for (its head) */
  owner: NodePath;
  id: types.Identifier;
  /** Head declarations (of a for owner) whose bindings live in the env */
  heads: NodePath<types.VariableDeclaration>[];
  /** Declarators whose bindings live in the env */
  decls: Set<NodePath<types.VariableDeclarator>>;
  /** Catch-clause params (of a catch body owner) copied into the env: the param itself stays, for the exception */
  params: Set<Binding>;
}

/**
 * Hoisting flattens every binding into one shared `state.<name>`, which loses JS's per-iteration
 * binding identity for closures created in loops (td-8tr). For each loop-scoped let/const that a
 * nested function references, this moves the binding into a per-iteration env object (`_env.x`):
 * - declared in a block inside a loop (incl. a for-of/in head, a catch param): a fresh `_env = {}` at each block entry
 * - declared in a switch inside a loop: a fresh `_env = {}` before the switch
 * - declared in a classic `for` head: created before the loop, copied (`_env = { ..._env }`) before each update
 * Each capturing closure (see `closureOf`) is wrapped as `((_env) => fn)(_env)`, so it keeps the env of the
 * iteration it was created in, shared with the loop body for that iteration. `_env` is itself an ordinary
 * (serializable) hoisted binding. Loops without capturing closures are left untouched.
 *
 * A method can't be wrapped by itself, so its whole object literal or class is. That evaluates the object/class's
 * other parts inside the wrapper too, which can't hold an `await`: such an object/class is a compile error.
 */
export function materializeLoopEnvs(funPath: NodePath<types.Function>, ownBindings: Set<Binding>) {
  const envOf = assignEnvs(funPath, new Set([...ownBindings, ...catchParams(funPath)]));
  if (envOf.size === 0) return;

  const closures = rewriteUses(funPath, envOf);
  const preludes = new Preludes();
  const registered = wrapClosures(funPath, closures, preludes);
  for (const env of new Set(envOf.values())) registered.push(...createEnv(funPath, env, preludes));
  registered.push(...preludes.insert());
  for (const p of registered) if (p.isVariableDeclaration()) p.scope.registerDeclaration(p);
}

/** Bindings of the catch-clause params in the fn's own body (not nested functions) */
function catchParams(funPath): Binding[] {
  const bindings = [];
  funPath.get("body").traverse({
    CatchClause(path) {
      if (!path.node.param) return;
      for (const name of Object.keys(path.get("param").getBindingIdentifiers())) bindings.push(path.scope.getBinding(name));
    },
    Function(path) { path.skip(); },
  });
  return bindings;
}

/**
 * The closure, under `fnNode`, that `path` sits in: code that may run after the current iteration, keeping its own
 *   reference to the bindings it uses. That is the outermost function, or object literal (for a method) or class (for
 *   a method or field initializer) holding `path`, or null if `path` runs as part of `fnNode`'s own code.
 *   Method/field keys and decorators are evaluated with their object/class: they don't count.
 */
function closureOf(path: NodePath, fnNode: types.Node): NodePath | null {
  let closure = null;
  for (let child = path, p = path.parentPath; p.node !== fnNode; child = p, p = p.parentPath) {
    if (child.key === "key" || child.listKey === "decorators") continue;
    if (p.isObjectMethod()) closure = p.parentPath;
    else if (p.isClassMethod() || p.isClassPrivateMethod()) closure = p.parentPath.parentPath;
    else if (p.isFunction()) closure = p;
    else if ((p.isClassProperty() || p.isClassPrivateProperty() || p.isClassAccessorProperty()) && child.key === "value") closure = p.parentPath.parentPath;
  }
  return closure;
}

/** Which env each captured loop binding moves to */
function assignEnvs(funPath, ownBindings: Set<Binding>) {
  const fnNode = funPath.node;
  const inLoop = (p) => !!p.findParent(q => q.node === fnNode || q.isLoop())?.isLoop();

  // Where a fresh env lives for `binding`: a block, a for-of/in (its body), or a classic for head
  function envOwner(binding: Binding) {
    if (binding.kind !== "let" && binding.kind !== "const") return null;
    const sp = binding.scope.path;
    if (sp.isForStatement()) return sp;
    if (sp.isForXStatement()) {
      const body = sp.get("body");
      return body.isBlockStatement() ? body : sp;
    }
    if ((sp.isBlockStatement() || sp.isSwitchStatement()) && inLoop(sp)) return sp;
    if (sp.isCatchClause() && inLoop(sp)) return sp.get("body");
    return null;
  }

  const isCaptured = (binding: Binding) =>
    [...binding.referencePaths, ...binding.constantViolations].some(p => closureOf(p, fnNode));

  const envs = new Map<types.Node, LoopEnv>(); // owner node -> env
  const envOf = new Map<Binding, LoopEnv>();

  // A captured binding pulls in every binding of the same declarator (a pattern is rewritten as a whole),
  // or the whole loop head
  for (const binding of ownBindings) {
    if (envOf.has(binding) || !isCaptured(binding)) continue;
    const owner = envOwner(binding);
    if (!owner) continue;
    let env = envs.get(owner.node);
    if (!env) envs.set(owner.node, env = { owner, id: funPath.scope.generateUidIdentifier("env"), heads: [], decls: new Set(), params: new Set() });
    if (binding.path.isCatchClause()) {
      for (const name of Object.keys(binding.path.get("param").getBindingIdentifiers())) {
        const b = binding.scope.getBinding(name);
        envOf.set(b, env);
        env.params.add(b);
      }
      continue;
    }
    const decl = binding.path.parentPath; // VariableDeclaration
    const declarators = binding.scope.path.isFor() ? decl.get("declarations") : [binding.path];
    for (const dec of declarators) {
      for (const name of Object.keys(dec.getBindingIdentifiers())) {
        const b = dec.scope.getBinding(name);
        if (b) envOf.set(b, env);
      }
      env.decls.add(dec);
    }
    if (binding.scope.path.isFor() && !env.heads.includes(decl)) env.heads.push(decl);
  }
  return envOf;
}

/**
 * Rewrites every use of a moved binding (declarations included, which `createEnv` then turns into assignments; not
 *   catch params, which stay) to `_env.name`. Returns the closures (see `closureOf`) captures sit in, with the envs
 *   they capture. A closure inside another one's eagerly evaluated part (eg. an arrow in an object literal with a
 *   capturing method) is created along with it, so is left to it.
 */
function rewriteUses(funPath, envOf: Map<Binding, LoopEnv>) {
  const t = util.getTypes();
  const fnNode = funPath.node;
  const closures = new Map<types.Node, { path: NodePath, envs: Set<LoopEnv> }>(); // closure node -> closure
  for (const { path, binding } of util.findBindingUses(funPath.get("body"), envOf)) {
    if (binding.path.isCatchClause() && binding.path.get("param").getBindingIdentifiers()[path.node.name] === path.node) continue;
    const env = envOf.get(binding);
    const closure = closureOf(path, fnNode);
    if (closure) {
      if (!closures.has(closure.node)) closures.set(closure.node, { path: closure, envs: new Set() });
      closures.get(closure.node).envs.add(env);
    }
    util.replaceVariableUse(path, t.memberExpression(t.cloneNode(env.id), t.identifier(binding.identifier.name)));
  }
  for (const binding of envOf.keys()) if (!binding.path.isCatchClause()) binding.scope.removeBinding(binding.identifier.name);

  for (const [node, closure] of closures) {
    let outer = null;
    for (let p = closure.path.parentPath; p.node !== fnNode; p = p.parentPath) if (closures.has(p.node)) outer = closures.get(p.node);
    if (outer) {
      for (const env of closure.envs) outer.envs.add(env);
      closures.delete(node);
    }
  }
  return closures;
}

/**
 * Statements to run on entering a block or switch: env creation, then wrapped function declarations. Put at the top of
 *   a block, or just before a switch (whose cases can't hold them).
 */
class Preludes {
  private scopes = new Map<types.Node, { path: NodePath<types.BlockStatement | types.SwitchStatement>, stmts: types.Statement[], fns: types.Statement[] }>();

  of(scope: NodePath<types.BlockStatement | types.SwitchStatement>) {
    if (!this.scopes.has(scope.node)) this.scopes.set(scope.node, { path: scope, stmts: [], fns: [] });
    return this.scopes.get(scope.node);
  }

  insert() {
    return [...this.scopes.values()].flatMap(({ path, stmts, fns }) => {
      if (path.isBlockStatement()) return path.unshiftContainer("body", [...stmts, ...fns]);
      return outermostLabeled(path).insertBefore([...stmts, ...fns]);
    });
  }
}

/** `path`, or the labeled statement(s) around it */
function outermostLabeled(path: NodePath) {
  while (path.parentPath.isLabeledStatement()) path = path.parentPath;
  return path;
}

/**
 * Wraps each capturing closure as `((_env) => fn)(_env)`, binding it to the envs of the iteration it is created in.
 *   Returns the declarations it inserted outside of preludes.
 */
function wrapClosures(funPath, closures: ReturnType<typeof rewriteUses>, preludes: Preludes): NodePath[] {
  const t = util.getTypes();
  const registered = [];
  for (const { path: fn, envs: fnEnvs } of closures.values()) {
    const ids = [...fnEnvs].map(e => e.id);
    const wrap = (expr) => t.callExpression(
      t.arrowFunctionExpression(ids.map(id => t.cloneNode(id)), expr),
      ids.map(id => t.cloneNode(id)),
    );
    if (fn.isObjectExpression() || fn.isClass()) assertNoAwait(funPath, fn);

    if (fn.isArrowFunctionExpression() || fn.isFunctionExpression() || fn.isObjectExpression() || fn.isClassExpression()) {
      fn.replaceWith(wrap(fn.node));
    } else if (fn.isClassDeclaration()) {
      // class C {} -> let C = ((_env) => class C {})(_env)
      const { node } = fn;
      fn.parentPath.scope.removeBinding(node.id.name);
      const expr = t.classExpression(node.id, node.superClass, node.body, node.decorators);
      registered.push(...fn.replaceWith(t.variableDeclaration("let", [t.variableDeclarator(t.cloneNode(node.id), wrap(expr))])));
    } else if (fn.isFunctionDeclaration()) {
      // Function declarations are hoisted to their block's top (or switch's entry); keep that, after the env creation
      const { node } = fn;
      const name = node.id.name;
      let scope = fn.parentPath;
      if (scope.isSwitchCase()) {
        scope = scope.parentPath;
        // Declared before the switch, so outside its scope: avoid clashing there (the function keeps its `name`)
        if (scope.parentPath.scope.hasBinding(name)) scope.scope.rename(name, scope.scope.generateUid(name));
      }
      if (!scope.isBlockStatement() && !scope.isSwitchStatement()) throw fn.buildCodeFrameError("@resumable: unexpected function declaration position");
      const expr = t.functionExpression(t.identifier(name), node.params, node.body, node.generator, node.async);
      preludes.of(scope).fns.push(t.variableDeclaration("const", [t.variableDeclarator(t.cloneNode(node.id), wrap(expr))]));
      fn.scope.removeBinding(node.id.name);
      fn.remove();
    }
  }
  return registered;
}

/**
 * Wrapping an object literal or class (for its methods) moves all of it into the wrapper, so it mustn't `await` (at
 *   this point a `yield`) outside of its methods.
 */
function assertNoAwait(funPath, target: NodePath) {
  target.traverse({
    "YieldExpression|AwaitExpression"(path) {
      if (closureOf(path, funPath.node)) return;
      const what = target.isClass() ? "class" : "object literal";
      throw target.buildCodeFrameError(
        `@resumable: this ${what} has a method capturing a per-iteration loop variable, so it can't also contain an \`await\`. ` +
        `Await into a variable before the ${what} instead.`,
      );
    },
  });
}

/**
 * Makes `env` fresh where its owner says, and turns the declarations of its (already rewritten, see `rewriteUses`)
 *   bindings into assignments. Returns the statements it inserted outside of preludes.
 */
function createEnv(funPath, env: LoopEnv, preludes: Preludes): NodePath[] {
  const t = util.getTypes();
  const { owner } = env;
  const create = t.variableDeclaration("let", [t.variableDeclarator(t.cloneNode(env.id), t.objectExpression([]))]);
  const assign = (target, value) => t.expressionStatement(t.assignmentExpression("=", target, value));

  // In-block declarations become assignments in place (a bare `let x;` needs nothing: the env is fresh)
  const done = new Set<NodePath>(env.heads);
  for (const dec of env.decls) {
    const declPath = dec.parentPath;
    if (done.has(declPath)) continue;
    done.add(declPath);
    const stmts = [];
    for (const d of declPath.get("declarations")) {
      if (!env.decls.has(d)) stmts.push(t.variableDeclaration(declPath.node.kind, [d.node]));
      else if (d.node.init) stmts.push(assign(d.node.id, d.node.init));
    }
    if (stmts.length) declPath.replaceWithMultiple(stmts);
    else declPath.remove();
  }

  if (owner.isForStatement()) {
    // for (let i = 0; test; update) -> let _env = {}; _env.i = 0; for (; test; _env = { ..._env }, update)
    const init = owner.node.init;
    const copy = t.assignmentExpression("=", t.cloneNode(env.id), t.objectExpression([t.spreadElement(t.cloneNode(env.id))]));
    owner.node.update = owner.node.update ? t.sequenceExpression([copy, owner.node.update]) : copy;
    owner.node.init = null;
    return outermostLabeled(owner).insertBefore([create, ...init.declarations.filter(d => d.init).map(d => assign(d.id, d.init))]);
  }

  const forX = owner.isForXStatement() ? owner : owner.parentPath.isForXStatement() && owner.key === "body" ? owner.parentPath : null;
  const stmts = [create];
  if (forX && env.heads.length) {
    // for (const PAT of xs) -> for (const _v of xs) { let _env = {}; PAT = _v; ... }
    const left = forX.node.left;
    const tmp = funPath.scope.generateUidIdentifier("v");
    stmts.push(assign(left.declarations[0].id, t.cloneNode(tmp)));
    forX.node.left = t.variableDeclaration(left.kind, [t.variableDeclarator(tmp)]);
    forX.scope.registerDeclaration(forX.get("left"));
  }
  // catch (e) { -> catch (e) { let _env = {}; _env.e = e;
  for (const b of env.params) stmts.push(assign(t.memberExpression(t.cloneNode(env.id), t.identifier(b.identifier.name)), t.identifier(b.identifier.name)));
  if (owner.isBlockStatement() || owner.isSwitchStatement()) preludes.of(owner).stmts.unshift(...stmts);
  else owner.get("body").replaceWith(t.blockStatement([...stmts, owner.node.body]));
  return [];
}
