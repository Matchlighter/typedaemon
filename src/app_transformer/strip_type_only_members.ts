import type { NodePath, PluginObj, types as t } from "@babel/core";

/**
 * Removes class members that only exist for TypeScript (`abstract x`, `declare x`, `x!: T`, `abstract m()`, overloads)
 * before other plugins see them.
 *
 * The decorators plugin treats them as real members and moves code into them (decorator expressions into a computed
 * key, initializers into the value). preset-typescript, which runs after it, then drops the member with that code in it,
 * or refuses the field for having a value. Hence `Program`: the decorators plugin transforms some classes (anonymous
 * ones) before a `Class` visitor would get to them.
 */
export function stripTypeOnlyMembersPlugin(): PluginObj {
    return {
        name: "strip_type_only_members",
        visitor: {
            Program(program) {
                program.traverse({
                    ClassProperty(path: NodePath<t.ClassProperty>) {
                        const { abstract, declare, definite, value, decorators } = path.node;
                        // With a value or decorators it's not type-only (or it's an error, which preset-typescript reports)
                        if ((abstract || declare || definite) && !value && !decorators?.length) path.remove();
                    },
                    ClassPrivateProperty({ node }: NodePath<t.ClassPrivateProperty>) {
                        // `#x!: T` does exist at runtime: only its `!` is type-only
                        if (!node.value) node.definite = false;
                    },
                    TSDeclareMethod(path: NodePath<t.TSDeclareMethod>) {
                        path.remove();
                    },
                });
            },
        },
    };
}
