<script setup lang="ts">
import { useData, withBase } from "vitepress";
import { computed } from "vue";

// Set `screenshot:` in index.md's frontmatter to an image in src/public/ to replace the placeholder
const { frontmatter } = useData();
const src = computed(() => (typeof frontmatter.value.screenshot === "string" ? frontmatter.value.screenshot : null));
</script>

<template>
  <div class="screenshot">
    <div class="screenshot-frame">
      <div class="screenshot-bar" aria-hidden="true"><span></span><span></span><span></span></div>
      <img v-if="src" :src="withBase(src)" alt="The Refract.Chat app" />
      <div v-else class="screenshot-placeholder">Screenshot coming soon</div>
    </div>
  </div>
</template>

<style scoped>
.screenshot {
  max-width: 1152px;
  margin: 0 auto;
  padding: 0 24px 64px;
}

.screenshot-frame {
  overflow: hidden;
  border: 1px solid var(--fusion-edge);
  border-radius: calc(var(--radius) + 6px);
  background: var(--fusion-reflection), var(--fusion-panel);
  box-shadow:
    0 30px 80px rgb(0 3 12 / 45%),
    0 0 0 1px rgb(112 227 255 / 6%),
    inset 0 1px 0 var(--fusion-highlight);
  backdrop-filter: var(--fusion-blur);
}

.screenshot-bar {
  display: flex;
  gap: 6px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--fusion-edge);
}

.screenshot-bar span {
  width: 10px;
  height: 10px;
  border-radius: 50%;
  background: var(--fusion-edge);
}

.screenshot-frame img {
  display: block;
  width: 100%;
}

.screenshot-placeholder {
  display: grid;
  place-items: center;
  aspect-ratio: 16 / 9;
  color: var(--vp-c-text-3);
  font-size: 15px;
  letter-spacing: 0.02em;
}
</style>
