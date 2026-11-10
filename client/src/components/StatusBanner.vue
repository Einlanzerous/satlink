<script setup lang="ts">
import { computed } from "vue";
import type { Banner, BannerSeverity, Reading } from "@satlink/shared";
import ReadingView from "./ReadingView.vue";

// The tone is the API's `severity`: the board never derives it from the counts.
const props = defineProps<{ banner: Reading<Banner> }>();

const TONE: Record<BannerSeverity, "ok" | "warn" | "bad" | "neutral"> = {
  ok: "ok",
  degraded: "warn",
  down: "bad",
  unknown: "neutral",
};
const GLYPH: Record<BannerSeverity, string> = { ok: "✓", degraded: "!", down: "✕", unknown: "?" };

function headline(b: Banner): string {
  if (b.worst !== undefined) {
    return `${b.worst.service} (${b.worst.env}) is ${b.worst.state}`;
  }
  return b.severity === "ok" ? "All probed services are healthy" : "Estate health is unknown";
}

const tone = computed(() =>
  props.banner.kind === "value" ? TONE[props.banner.value.severity] : "neutral",
);

function counts(b: Banner): Array<[string, number]> {
  const c = b.counts;
  return [
    ["healthy", c.healthy],
    ["unhealthy", c.unhealthy],
    ["unreachable", c.unreachable],
    ["unprobed", c.unprobed],
    ["no data", c.noData],
    ["stale", c.stale],
  ];
}
</script>

<template>
  <section
    class="banner"
    :class="`tone-${tone}`"
    aria-label="Estate status"
    :data-severity="banner.kind === 'value' ? banner.value.severity : banner.kind"
  >
    <ReadingView :reading="banner">
      <template #value="{ value }">
        <span class="glyph" aria-hidden="true">{{ GLYPH[value.severity] }}</span>
        <span class="headline">{{ headline(value) }}</span>
        <span class="text">{{ value.text }}</span>
        <ul class="counts">
          <li v-for="[name, n] in counts(value)" :key="name">
            <span class="n">{{ n }}</span> {{ name }}
          </li>
        </ul>
      </template>
    </ReadingView>
  </section>
</template>

<style scoped>
.banner {
  border: 1px solid var(--banner-border);
  background: var(--banner-bg);
  border-radius: var(--radius-card);
  padding: 14px 18px;
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 14px;
}

.banner :deep(.reading) {
  gap: 6px 14px;
  align-items: center;
}

.tone-ok {
  background: var(--chip-ok-bg);
  border-color: var(--state-ok);
  color: var(--chip-ok-fg);
}

.tone-bad {
  background: var(--chip-bad-bg);
  border-color: var(--state-bad);
  color: var(--chip-bad-fg);
}

.tone-warn {
  color: var(--chip-warn-fg);
}

.tone-neutral {
  background: var(--chip-neutral-bg);
  border: 1px dashed var(--text-faint);
  color: var(--text);
}

.glyph {
  font-weight: 700;
}

.headline {
  font-weight: 600;
  font-size: 15px;
}

.text {
  font-size: 13px;
}

.counts {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  font-size: 12px;
}

.n {
  font-family: var(--font-mono);
  font-weight: 600;
}
</style>
