// @ts-check
import { Converter, ReflectionKind } from "typedoc";

/**
 * Class members named with a leading `_` are internal by convention: leave them out of the API docs.
 * Lets `excludeProtected` stay off, so the protected hooks entity subclasses override are documented.
 * @param {import("typedoc").Application} app
 */
export function load(app) {
    app.converter.on(Converter.EVENT_RESOLVE_BEGIN, (context) => {
        const members = context.project.getReflectionsByKind(ReflectionKind.Property | ReflectionKind.Method | ReflectionKind.Accessor);
        for (const member of members.filter(m => m.name.startsWith("_"))) context.project.removeReflection(member);
    });
}
