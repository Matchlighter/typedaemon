export default {
    sentry: { system_dsn: null },
    dashboard: { token: "e2e" },
    plugins: {
        esm_type_module: { type: "td-esm-type-module", marker: "a" },
        esm_mjs: { type: "td-esm-mjs", marker: "b" },
        cjs_control: { type: "td-cjs-control", marker: "c" },
    },
    apps: {},
};
