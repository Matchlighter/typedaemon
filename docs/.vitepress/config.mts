import fs from "node:fs";
import path from "node:path";
import { defineConfig, type DefaultTheme } from "vitepress";

import { entityDomains, guides } from "./guides";
import { listReleases } from "./releases";

const REPO = "https://github.com/Matchlighter/typedaemon";

// Written by typedoc-vitepress-theme (`yarn api`). Missing if typedoc hasn't run yet.
function apiSidebar(): DefaultTheme.SidebarItem[] {
    const file = path.resolve(__dirname, "..", "api", "typedoc-sidebar.json");
    if (!fs.existsSync(file)) return [];
    return JSON.parse(fs.readFileSync(file, "utf8"));
}

export default defineConfig({
    title: "TypeDaemon",
    description: "Home Assistant automations in TypeScript",
    base: "/typedaemon/",
    lastUpdated: true,
    // Design briefs are internal working docs, not user documentation
    srcExclude: ["design/**"],
    // Brand icons come straight from the repo's icon/ sources, served at the site root
    vite: { publicDir: path.resolve(__dirname, "../../icon") },
    head: [["link", { rel: "icon", type: "image/svg+xml", href: "/typedaemon/typedaemon-o3-upright-bg.svg" }]],

    markdown: {
        config(md) {
            // API pages come from JSDoc, which may hold HA templates (`{{ ... }}`): keep Vue from interpolating them
            const render = md.render.bind(md);
            md.render = (src, env) => {
                const html = render(src, env);
                return env?.relativePath?.startsWith("api/") ? `<div v-pre>${html}</div>` : html;
            };
        },
    },

    themeConfig: {
        logo: "/typedaemon-o3-upright-bg.svg",
        nav: [
            { text: "Guides", link: "/guides/getting-started", activeMatch: "^/guides/" },
            { text: "API", link: "/api/", activeMatch: "^/api/" },
            { text: "Releases", link: "/releases/", activeMatch: "^/releases/" },
            { text: "License", link: "/license" },
        ],

        sidebar: {
            "/guides/": [
                { text: "Guides", items: guides.map((g) => ({ text: g.text, link: `/guides/${g.slug}` })) },
                { text: "Entity domains", items: entityDomains.map((d) => ({ text: d.text, link: `/guides/entities/${d.slug}` })) },
            ],
            "/api/": [
                { text: "API Reference", link: "/api/", items: apiSidebar() },
            ],
            "/releases/": [
                {
                    text: "Releases",
                    link: "/releases/",
                    items: listReleases().map((r) => ({ text: r.version, link: r.link })),
                },
            ],
        },

        search: { provider: "local" },
        outline: "deep",
        socialLinks: [{ icon: "github", link: REPO }],
        editLink: {
            // API pages are generated from JSDoc: send edits to the source instead.
            // Serialized to the client, so it can't reference module-level constants.
            pattern: ({ filePath }) => filePath.startsWith("api/")
                ? "https://github.com/Matchlighter/typedaemon/tree/master/src"
                : `https://github.com/Matchlighter/typedaemon/edit/master/docs/${filePath}`,
        },
    },
});
