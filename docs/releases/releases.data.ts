import { defineLoader } from "vitepress";

import { listReleases, RELEASES_DIR, type ReleaseEntry } from "../.vitepress/releases";

declare const data: ReleaseEntry[];
export { data };

export default defineLoader({
    watch: [`${RELEASES_DIR}/*.md`],
    load: () => listReleases(),
});
