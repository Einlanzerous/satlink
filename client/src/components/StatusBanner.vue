<script setup lang="ts">
import { computed } from "vue";
import type { Banner, BannerSeverity, Reading } from "@satlink/shared";
import { assertNever } from "../lib/reading";
import ReadingView from "./ReadingView.vue";

// The tone is the API's `severity`: the board never derives it from the counts. It does check
// that the counts agree with it, because a green banner next to "2 unhealthy" is the one lie this
// board must not tell: a severity the counts contradict is drawn as inconsistent, in neutral.
const props = defineProps<{ banner: Reading<Banner> }>();

type Tone = "ok" | "warn" | "bad" | "neutral";
const TONE: Record<BannerSeverity, Tone> = {
  ok: "ok",
  degraded: "warn",
  down: "bad",
  unknown: "neutral",
};
const GLYPH: Record<BannerSeverity, string> = { ok: "✓", degraded: "!", down: "✕", unknown: "?" };

function consistent(b: Banner): boolean {
  const c = b.counts;
  switch (b.severity) {
    case "ok":
      return c.unhealthy === 0 && c.unreachable === 0 && c.stale === 0 && c.noData === 0;
    case "degraded":
      return c.unhealthy > 0;
    case "down":
      return c.unreachable > 0;
    case "unknown":
      return true;
    default:
      return assertNever(b.severity);
  }
}

// Only what the API said: the worst service when it names one, else its own text.
function headline(b: Banner): string {
  return b.worst !== undefined ? `${b.worst.service} (${b.worst.env}) is ${b.worst.state}` : b.text;
}

const view = computed(() => {
  const r = props.banner;
  if (r.kind !== "value")
    return { tone: "neutral" as Tone, severity: r.kind, glyph: "?", ok: true };
  const ok = consistent(r.value);
  return {
    tone: ok ? TONE[r.value.severity] : ("neutral" as Tone),
    severity: ok ? r.value.severity : "inconsistent",
    glyph: ok ? GLYPH[r.value.severity] : "?",
    ok,
  };
});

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
    :class="`tone-${view.tone}`"
    aria-label="Estate status"
    :data-severity="view.severity"
  >
    <ReadingView :reading="banner">
      <template #value="{ value }">
        <span class="glyph" aria-hidden="true">{{ view.glyph }}</span>
        <span v-if="!view.ok" class="headline"
          >Inconsistent banner: its severity and its counts disagree</span
        >
        <span v-else class="headline">{{ headline(value) }}</span>
        <span v-if="!view.ok || value.worst !== undefined" class="text">{{ value.text }}</span>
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
