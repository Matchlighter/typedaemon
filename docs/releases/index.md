<script setup>
import { withBase } from "vitepress"
import { data as releases } from "./releases.data"
</script>

# Releases

Notes for major and minor releases. Every release also has a generated change list on its [GitHub release](https://github.com/Matchlighter/typedaemon/releases) page.

<!-- Explicit .html: versions contain dots, so extensionless URLs would not resolve on static hosting (cleanUrls is off) -->
<ul v-if="releases.length">
  <li v-for="r in releases" :key="r.version"><a :href="withBase(`${r.link}.html`)">{{ r.title }}</a></li>
</ul>
<p v-else>No release notes yet.</p>
