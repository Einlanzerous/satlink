<script setup lang="ts">
import { computed } from "vue";
import type { OverviewPanels } from "@satlink/shared";
import {
  asCount,
  asLatency,
  asTokens,
  asUsd,
  cardView,
  figure,
  slices,
  unpricedNote,
  type Figure,
} from "../lib/llm-usage";
import Card from "./Card.vue";
import InfoTip from "./InfoTip.vue";

// The full-width LLM usage card (SATL-102), drawn from the design's LlmUsage* frames. It links
// nowhere. Every reading kind and reason class is decided in lib/llm-usage.ts; this only draws.
const props = defineProps<{ reading: OverviewPanels["llmUsage"]; generatedAt: string }>();

const view = computed(() => cardView(props.reading, props.generatedAt));

const SLICE_COLOURS = ["slice-1", "slice-2", "slice-3", "slice-4"] as const;

const usage = computed(() => (view.value.state === "value" ? view.value.usage : null));
const calls = computed<Figure | null>(() =>
  usage.value ? figure(usage.value.calls, asCount, "Unavailable") : null,
);
const today = computed<Figure | null>(() =>
  usage.value ? figure(usage.value.notionalUsd.today, asUsd, "Unavailable") : null,
);
const week = computed<Figure | null>(() =>
  usage.value ? figure(usage.value.notionalUsd.sevenDay, asUsd, "Unavailable") : null,
);
const input = computed<Figure | null>(() =>
  usage.value ? figure(usage.value.inputTokens, asTokens, "Unavailable") : null,
);
const output = computed<Figure | null>(() =>
  usage.value ? figure(usage.value.outputTokens, asTokens, "Unavailable") : null,
);
// "no calls" is only true when the calls figure is a measured 0; any other gap is just unavailable.
const p95 = computed<Figure | null>(() => {
  const u = usage.value;
  if (!u) return null;
  const noCalls = u.calls.kind === "value" && u.calls.value === 0;
  return figure(u.turnP95Ms, asLatency, noCalls ? "no calls" : "Unavailable");
});
const parts = computed(() => (usage.value ? slices(usage.value.models) : []));
const strip = computed(() => {
  let x = 0;
  return parts.value.map((p, i) => {
    const rect = { x, w: Math.max(p.percent - 0.5, 0.3), cls: SLICE_COLOURS[Math.min(i, 3)] };
    x += p.percent;
    return rect;
  });
});
const stripLabel = computed(
  () =>
    `Share of tokens by model, last 7 days: ${parts.value
      .map((p) => `${p.name}${p.folded === null ? "" : ` (${p.folded})`} ${Math.round(p.percent)}%`)
      .join(", ")}`,
);
const lowerBound = computed(() => usage.value?.notionalUsd.floor === true);
</script>

<template>
  <Card
    class="llm"
    :class="{ stale: view.state === 'value' && view.stale }"
    aria-label="LLM usage"
    :data-state="view.state === 'value' && view.stale ? 'stale' : view.state"
  >
    <div class="head">
      <div class="title">
        <h2>LLM usage</h2>
        <div class="sub">recorded by Switchyard</div>
      </div>

      <div v-if="view.state === 'value'" class="meta">
        <span class="window"
          >UTC day · {{ view.stale ? `to ${view.asOf.to.slice(0, 5)}` : "today so far" }}</span
        >
        <span v-if="!view.stale" class="asof tip right">
          <InfoTip>
            <template #trigger>hourly rollup · as of {{ view.asOf.to }}</template>
            Switchyard's hourly rollup can trail its transcript sweep by up to an hour, so the
            figures may cover a little less than this hour.
          </InfoTip>
        </span>
        <template v-else>
          <span class="asof">as of {{ view.asOf.to }} · {{ view.asOf.age }} old</span>
          <span class="stale-chip">Stale</span>
        </template>
      </div>
      <div v-else-if="view.state === 'unavailable'" class="meta">
        <span class="window">UTC day · today so far</span>
        <span class="chip unavailable tip right">
          <InfoTip>
            <template #trigger>Unavailable</template>
            When the latest run fails, Satlink hides the earlier figures so an old number is never
            read as current.
          </InfoTip>
        </span>
      </div>
      <div v-else class="meta">
        <span class="chip not-wired tip right">
          <InfoTip>
            <template #trigger>Not wired</template>
            Waiting for the first collector run. Fills in once Switchyard's hourly LLM rollup
            completes and Satlink reads it with an instance-wide token. It will show calls today,
            notional spend, tokens, p95 turn time and the 7-day split by model.
          </InfoTip>
        </span>
      </div>
    </div>

    <template v-if="view.state === 'value' && usage !== null">
      <p v-if="view.stale" class="stale-note" role="status">
        Satlink's collector hasn't completed a run since {{ view.asOf.lastRun }}. It calls a reading
        stale after 60 minutes. These are the {{ view.asOf.to.slice(0, 5) }} figures, kept so you
        can still read them, not today's latest.
      </p>

      <div class="figures">
        <div class="fig" data-fig="calls">
          <div class="label">Calls today</div>
          <div class="big" :class="{ words: calls!.kind === 'none' }">{{ calls!.text }}</div>
          <div class="note">since 00:00 UTC</div>
        </div>

        <div class="fig" data-fig="spend">
          <div class="label">Notional spend</div>
          <div class="big" :class="{ words: today!.kind === 'none' }">
            <span v-if="lowerBound && today!.kind === 'number'" class="atleast">at least</span>
            {{ today!.text }}
          </div>
          <div class="note">
            today · 7 days
            <span v-if="lowerBound && week!.kind === 'number'" class="atleast">at least </span>
            <span class="mono">{{ week!.text }}</span>
          </div>
          <span v-if="lowerBound" class="chip unpriced tip right">
            <InfoTip>
              <template #trigger>excludes unpriced models</template>
              {{ unpricedNote(usage.models) }}
            </InfoTip>
          </span>
          <div class="note faint">API list-price equivalent</div>
        </div>

        <div class="fig" data-fig="tokens">
          <div class="label">Tokens today</div>
          <div class="big" :class="{ words: input!.kind === 'none' }">
            {{ input!.text }}<span v-if="input!.kind === 'number'" class="unit"> in</span>
          </div>
          <div class="note">
            <span class="mono">{{ output!.text }}</span
            ><template v-if="output!.kind === 'number'"> out</template>
          </div>
        </div>

        <div class="fig" data-fig="p95">
          <div class="label">p95 turn time (approx.)</div>
          <div class="big" :class="{ words: p95!.kind === 'none' }">
            {{ p95!.text
            }}<span v-if="p95!.kind === 'number' && p95!.unit" class="unit"> {{ p95!.unit }}</span>
          </div>
          <div class="note">
            {{
              p95!.kind === "none" && p95!.text === "no calls"
                ? "nothing to time yet today"
                : "time per turn, not API latency"
            }}
          </div>
        </div>

        <div class="fig errors" data-fig="error-rate">
          <div class="label">Error rate</div>
          <span class="chip not-wired tip right">
            <InfoTip>
              <template #trigger>Not wired: needs {{ usage.errorRate.ticket }}</template>
              Switchyard's transcript sweep records calls that finished, never ones that failed, so
              any rate here would read 0%. This fills in when {{ usage.errorRate.ticket }} adds
              failure records.
            </InfoTip>
          </span>
        </div>
      </div>

      <div v-if="parts.length > 0" class="models">
        <div class="models-title">
          By model, last 7 days
          <span class="muted">· share of tokens · names as recorded</span>
        </div>
        <svg
          role="img"
          :aria-label="stripLabel"
          width="100%"
          height="10"
          viewBox="0 0 100 10"
          preserveAspectRatio="none"
        >
          <rect
            v-for="(r, i) in strip"
            :key="i"
            :class="r.cls"
            :x="r.x"
            y="0"
            :width="r.w"
            height="10"
            rx="1.5"
          />
        </svg>
        <ul class="legend">
          <li v-for="(p, i) in parts" :key="p.name" :class="{ extra: i > 0 }">
            <span class="swatch" :class="SLICE_COLOURS[Math.min(i, 3)]" />
            <span class="mono">{{ p.name }}{{ p.folded === null ? "" : ` (${p.folded})` }}</span>
            <span class="mono muted">{{ Math.round(p.percent) }}%</span>
            <span v-if="p.unpriced" class="tag">unpriced</span>
          </li>
          <li v-if="parts.length > 1" class="more muted">· {{ parts.length - 1 }} more</li>
        </ul>
      </div>
    </template>

    <template v-else-if="view.state === 'unavailable'">
      <div class="body" role="status">
        <template v-if="view.view.how === 'cause'">
          <p class="headline">{{ view.view.cause.headline }}</p>
          <p>{{ view.view.cause.body }}</p>
          <p v-if="view.view.cause.retry !== null">{{ view.view.cause.retry }}</p>
        </template>
        <template v-else>
          <p class="headline">Satlink can't read LLM usage right now.</p>
          <p>Earlier figures are hidden. Satlink tries again within about 30 minutes.</p>
        </template>
        <p v-if="view.lastGood !== null" class="last">
          <span class="muted">Last good data</span> {{ view.lastGood }}
        </p>
      </div>
    </template>

    <template v-else>
      <div class="body" role="status">
        <p class="headline">
          Switchyard's LLM-usage collector has never completed a run, so there's nothing to show
          yet.
        </p>
        <p>This is not zero usage.</p>
        <p class="muted">
          Waiting for the first collector run. What flips it: first completed hourly rollup.
        </p>
      </div>
    </template>
  </Card>
</template>

<style scoped>
/* The card sizes its own columns from its own width: the Overview column, a phone and the Fold's
   left pane all hold it at different widths (container queries, Firefox 110+). */
.llm {
  container-type: inline-size;
  gap: 14px;
}

.llm.stale {
  border-color: var(--banner-border);
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px 16px;
}

.title {
  min-width: 0;
}

h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.sub,
.note,
.muted {
  font-size: 12px;
  color: var(--text-muted);
}

.faint {
  color: var(--text-faint);
}

.meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}

.window {
  font-family: var(--font-mono);
  font-size: 11.5px;
  padding: 3px 8px;
  border-radius: var(--radius-chip);
  background: var(--surface-sunken);
  border: 1px solid var(--border);
  color: var(--text-nav);
  white-space: nowrap;
}

.asof {
  font-size: 12px;
  color: var(--text-muted);
}

.tip {
  position: relative;
  display: inline-flex;
  max-width: 100%;
}

.tip :deep(.note-box),
.tip :deep(.note) {
  max-width: min(52ch, calc(100vw - 48px));
  white-space: normal;
}

/* A note opens toward the card's middle: its anchors sit in the right half or are narrow chips. */
.tip.right :deep(.note) {
  left: auto;
  right: 0;
  width: min(290px, calc(100cqi - 36px));
}

.tip :deep(.trigger.wrapping) {
  text-align: left;
  text-decoration: underline dotted;
  text-decoration-thickness: 1px;
  text-underline-offset: 3px;
}

.chip {
  display: inline-flex;
  min-height: 24px;
  align-items: center;
  padding: 2px 8px;
  border-radius: var(--radius-chip);
  font-size: 11px;
  font-weight: 700;
  letter-spacing: 0.02em;
  line-height: 1.3;
  background: var(--surface-sunken);
  color: var(--text-nav);
}

.chip.not-wired,
.chip.unavailable {
  border: 1px dashed var(--text-faint);
}

.chip.unpriced {
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
  align-self: flex-start;
}

.stale-chip {
  font-size: 11px;
  font-weight: 700;
  padding: 2px 8px;
  border-radius: var(--radius-chip);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.stale-note {
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
  font-size: 13px;
  line-height: 1.45;
}

/* Two by two until the card is wide enough for five across. */
.figures {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px 0;
  border-top: 1px solid var(--border-faint);
  padding-top: 14px;
}

.fig {
  display: flex;
  flex-direction: column;
  gap: 5px;
  min-width: 0;
  padding: 0 14px;
}

.fig:nth-child(odd) {
  padding-left: 0;
}

.fig:nth-child(even) {
  border-left: 1px solid var(--border-faint);
}

.label {
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  line-height: 1.3;
}

.big {
  font-family: var(--font-mono);
  font-size: 28px;
  font-weight: 500;
  letter-spacing: -0.03em;
  line-height: 1.15;
  overflow-wrap: anywhere;
}

/* Words in a figure's place (no calls, unavailable) are not a number and are not drawn like one. */
.big.words {
  font-family: var(--font-sans);
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0;
  color: var(--text-muted);
}

.atleast {
  font-family: var(--font-sans);
  font-size: 13px;
  font-weight: 600;
  letter-spacing: 0;
  color: var(--text-muted);
}

.unit {
  margin-left: 0.25em;
  font-family: var(--font-sans);
  font-size: 13px;
  letter-spacing: 0;
  color: var(--text-muted);
}

.mono {
  font-family: var(--font-mono);
}

.note .mono {
  color: var(--text);
}

/* The error rate is one row on narrow cards: the label and its chip. */
.errors {
  grid-column: 1 / -1;
  flex-direction: row;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 10px 0 0;
  border-left: 0;
  border-top: 1px solid var(--border-faint);
}

.models {
  display: flex;
  flex-direction: column;
  gap: 8px;
  border-top: 1px solid var(--border-faint);
  padding-top: 12px;
}

.models-title {
  font-size: 13px;
  font-weight: 600;
}

.models-title .muted {
  font-weight: 400;
}

.slice-1 {
  fill: var(--accent);
  background: var(--accent);
}

.slice-2 {
  fill: #ff8a1f;
  background: #ff8a1f;
}

.slice-3 {
  fill: var(--state-info);
  background: var(--state-info);
}

.slice-4 {
  fill: var(--text-faint);
  background: var(--text-faint);
}

.legend {
  display: flex;
  flex-wrap: wrap;
  gap: 6px 18px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.legend li {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  white-space: nowrap;
}

.legend .more {
  display: none;
}

.swatch {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  flex: 0 0 10px;
}

.tag {
  font-size: 11px;
  font-weight: 700;
  padding: 0 6px;
  border-radius: var(--radius-chip);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  border-top: 1px solid var(--border-faint);
  padding-top: 12px;
}

.body p {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
}

.body .headline {
  font-size: 15px;
  font-weight: 650;
}

.body .last {
  font-size: 12px;
}

@container (min-width: 720px) {
  .figures {
    grid-template-columns: repeat(5, minmax(0, 1fr));
    gap: 0;
  }

  .fig,
  .fig:nth-child(odd) {
    padding: 0 14px;
  }

  .fig:first-child {
    padding-left: 0;
  }

  .fig:nth-child(odd):not(:first-child) {
    border-left: 1px solid var(--border-faint);
  }

  .errors {
    grid-column: auto;
    flex-direction: column;
    align-items: flex-start;
    justify-content: flex-start;
    padding: 0 14px;
    border-top: 0;
    border-left: 1px solid var(--border-faint);
  }
}

/* A phone names only the top model and counts the rest; the strip still draws them all. */
@container (max-width: 459px) {
  .legend li.extra {
    display: none;
  }

  .legend .more {
    display: inline-flex;
  }

  .big {
    font-size: 24px;
  }
}
</style>
