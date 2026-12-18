<script setup>
import { withBase } from "vitepress"
import { data as releases } from "./releases.data"
</script>

# Releases

Notes for every major and minor release, and for patches that have them. These are the same notes as the [GitHub releases](https://github.com/Matchlighter/typedaemon/releases); a patch without notes here has its change list only on GitHub.

<!-- Explicit .html: versions contain dots, so extensionless URLs would not resolve on static hosting (cleanUrls is off) -->
<ul v-if="releases.length">
  <li v-for="r in releases" :key="r.version"><a :href="withBase(`${r.link}.html`)">{{ r.title }}</a></li>
</ul>
<p v-else>No release notes yet.</p>
