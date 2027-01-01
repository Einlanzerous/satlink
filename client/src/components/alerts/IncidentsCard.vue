<script setup lang="ts">
import type { AlertIncident, AlertsResponse } from "@satlink/shared";
import { computed, nextTick, onMounted, ref, watch } from "vue";
import {
  incidentDuration,
  previewLines,
  signalText,
  splitIncidents,
  stepView,
  timeBar,
} from "../../lib/alerts";
import { formatTime } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import ToneChip from "./ToneChip.vue";

// Satlink's own record of each incident and what became of the message about it (SATL-215). The
// preview under each step is the text as stored, drawn as Catenary draws a message: plain text,
// because neither Catenary client renders markdown. It is not read back from Catenary.
const props = defineProps<{
  incidents: AlertsResponse["incidents"];
  evaluator: AlertsResponse["evaluator"];
  more: boolean;
  now: number;
  /** Good checks in a row before an open incident recovers. */
  recoveryChecks: number;
}>();

const split = computed(() => splitIncidents(props.incidents, props.now));
const showOlder = ref(false);

// A post links here as `/alerts#incident-<id>`: open the fold when the card is in it, then scroll
// to the card once. Only the first data that holds it, so a 30 s refresh never moves the page.
let scrolled = false;
async function scrollToHash() {
  const id = decodeURIComponent(location.hash.slice(1));
  if (scrolled || !id.startsWith("incident-")) return;
  const target = props.incidents.find((i) => `incident-${i.id}` === id);
  if (!target) return;
  scrolled = true;
  if (split.value.older.includes(target)) showOlder.value = true;
  await nextTick();
  document.getElementById(id)?.scrollIntoView({ block: "start" });
}
onMounted(scrollToHash);
watch(() => props.incidents, scrollToHash);

const steps = (i: AlertIncident) => i.events.map(stepView);
const downStep = (i: AlertIncident) => steps(i).find((s) => s.kind === "detected");
const upStep = (i: AlertIncident) => steps(i).find((s) => s.kind === "resolved");
const bar = (i: AlertIncident) => timeBar(i);
</script>

<template>
  <Card class="incidents" aria-label="Incidents">
    <div class="head">
      <div>
        <h2>Incidents and their posts</h2>
        <p class="sub">Open first. Each step shows the exact text posted to Catenary.</p>
      </div>
      <p class="detect" data-detection>
        <ReadingView :reading="evaluator">
          <template #value="{ value }">
            <ToneChip tone="ok" label="Detecting" />
            <span class="count" :class="{ hot: value.open > 0 }">{{ value.open }} open</span>
          </template>
        </ReadingView>
      </p>
    </div>
    <p v-if="evaluator.kind !== 'value'" class="stopped" role="note">
      Detection is not running, so nothing is opening or closing incidents. What is listed may be
      out of date.
    </p>

    <p v-if="incidents.length === 0" class="empty" data-empty>
      No incident has been recorded. When a watched service fails 3 checks in a row it appears here.
    </p>
    <ol v-else class="list">
      <li
        v-for="i in split.full"
        :id="`incident-${i.id}`"
        :key="i.id"
        class="incident"
        :class="i.state"
        :data-state="i.state"
        :data-subject="i.subject"
      >
        <div class="top">
          <span class="pill" :class="i.state === 'open' ? 'down' : 'up'" data-pill>
            <span aria-hidden="true">{{ i.state === "open" ? "▼" : "▲" }}</span>
            {{ i.state === "open" ? "Down" : "Recovered" }}
          </span>
          <strong class="subject">{{ i.subject }}</strong>
          <span class="when" :class="{ hot: i.state === 'open' }">
            <template v-if="i.state === 'open'">
              since {{ formatTime(i.openedAt) }} · {{ incidentDuration(i, now) }}
            </template>
            <template v-else>
              {{ formatTime(i.openedAt) }} → {{ formatTime(i.resolvedAt!) }} · down
              {{ incidentDuration(i, now) }}
            </template>
          </span>
        </div>
        <p class="signal">Seen by {{ signalText(i.signal) }}.</p>

        <div v-if="bar(i)" class="bar" role="img" :aria-label="bar(i)!.text" data-timebar>
          <div class="track">
            <div class="span" :style="{ left: `${bar(i)!.left}%`, width: `${bar(i)!.width}%` }" />
          </div>
          <div class="ticks" aria-hidden="true">
            <span>{{ bar(i)!.ticks.start }}</span>
            <span>{{ bar(i)!.ticks.down }} ▼</span>
            <span>▲ {{ bar(i)!.ticks.up }}</span>
            <span>{{ bar(i)!.ticks.end }}</span>
          </div>
        </div>

        <ol class="steps">
          <template v-for="s in [downStep(i), upStep(i)]" :key="s?.kind">
            <li v-if="s" class="step" :class="s.kind" :data-kind="s.kind">
              <span class="marker" aria-hidden="true">
                <!-- Drawn, not a ▼/▲ character: a font sets those off-center. Set between its
                centroid and its box center, which is where a triangle looks centered. -->
                <svg viewBox="0 0 24 24" width="24" height="24">
                  <path :d="s.marker === '▼' ? 'M7 8.25h10l-5 9z' : 'M7 15.75h10l-5-9z'" />
                </svg>
              </span>
              <div class="body">
                <div class="line">
                  <span class="what">{{ s.label }}</span>
                  <span class="at">{{
                    s.kind === "detected" ? `detected ${formatTime(s.at)}` : formatTime(s.at)
                  }}</span>
                  <ToneChip
                    plain
                    :tone="s.post.tone"
                    :label="s.post.label"
                    :unknown="s.post.label === 'Waiting to post'"
                    :href="s.post.href"
                    :name="s.post.hrefName"
                  />
                  <span v-if="s.post.detail" class="detail">{{ s.post.detail }}</span>
                </div>
                <div class="preview" data-preview>
                  <span class="first">{{ previewLines(s.text).head }}</span>
                  <span v-for="(l, n) in previewLines(s.text).rest" :key="n" class="more-line">{{
                    l
                  }}</span>
                </div>
              </div>
            </li>
          </template>
          <li v-if="i.state === 'open'" class="step waiting" data-kind="waiting">
            <span class="marker" aria-hidden="true"><span class="pulse" /></span>
            <div class="body">
              <div class="line">
                <span class="what">Recovery</span>
                <span class="detail">waiting for {{ recoveryChecks }} healthy checks in a row</span>
              </div>
            </div>
          </li>
        </ol>
      </li>
    </ol>

    <div v-if="split.older.length > 0" class="older">
      <button
        type="button"
        class="toggle"
        :aria-expanded="showOlder"
        aria-controls="older-incidents"
        @click="showOlder = !showOlder"
      >
        {{
          showOlder
            ? "Hide older incidents"
            : `Show ${split.older.length} older ${split.older.length === 1 ? "incident" : "incidents"}`
        }}
      </button>
      <ol v-show="showOlder" id="older-incidents" class="folded">
        <li
          v-for="i in split.older"
          :id="`incident-${i.id}`"
          :key="i.id"
          class="incident row"
          :data-state="i.state"
          :data-subject="i.subject"
        >
          <span class="pill small up"><span aria-hidden="true">▲</span> Recovered</span>
          <span class="name"
            ><strong>{{ i.subject }}</strong>
            <span class="muted">· {{ signalText(i.signal) }}</span></span
          >
          <span class="mono muted">{{ incidentDuration(i, now) }}</span>
          <span class="mono muted">{{ formatTime(i.openedAt) }}</span>
        </li>
      </ol>
    </div>
    <p v-if="more" class="more" data-more>Older incidents exist and are not listed.</p>
  </Card>
</template>

<style scoped>
.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  flex-wrap: wrap;
  gap: 8px 14px;
}

h2 {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
}

p {
  margin: 0;
}

.sub,
.signal,
.more,
.empty,
.detail {
  font-size: 12px;
  color: var(--text-muted);
}

.sub {
  font-size: 13px;
  margin-top: 2px;
}

.empty {
  font-size: 13px;
  line-height: 1.5;
}

.detect {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
}

.count {
  font-family: var(--font-mono);
  color: var(--text-muted);
}

.count.hot {
  color: var(--chip-bad-fg);
}

.stopped {
  font-size: 12px;
  line-height: 1.45;
  padding: 8px 10px;
  border-radius: var(--radius-item);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.list,
.steps,
.folded {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.list {
  gap: 16px;
}

/* A card each. An open one is red-tinted; a resolved one is an ordinary card. */
.incident:not(.row) {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
  border: 1px solid var(--border);
  border-radius: 12px;
  scroll-margin-top: 16px;
}

.incident.open {
  background: color-mix(in srgb, var(--state-bad) 7%, var(--surface));
  border-color: color-mix(in srgb, var(--state-bad) 45%, var(--border));
}

.top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 12px;
}

.pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  padding: 5px 10px;
  border-radius: 8px;
}

.pill.small {
  font-size: 11px;
  letter-spacing: 0.05em;
  padding: 3px 8px;
  border-radius: var(--radius-chip);
  justify-self: start;
}

.pill.down {
  background: var(--chip-bad-bg);
  color: var(--chip-bad-fg);
}

.pill.up {
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
}

.subject {
  font-size: 20px;
  letter-spacing: -0.01em;
  overflow-wrap: anywhere;
}

.when {
  font-family: var(--font-mono);
  font-size: 13px;
  color: var(--text-muted);
}

.when.hot {
  color: var(--chip-bad-fg);
}

.bar .track {
  position: relative;
  height: 14px;
  border-radius: 4px;
  overflow: hidden;
  background: color-mix(in srgb, var(--state-ok) 22%, var(--surface));
}

.bar .span {
  position: absolute;
  top: 0;
  bottom: 0;
  background: var(--state-bad);
}

.ticks {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  margin-top: 5px;
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--text-muted);
}

.steps {
  gap: 0;
}

.step {
  display: grid;
  grid-template-columns: 24px minmax(0, 1fr);
  column-gap: 12px;
  position: relative;
}

/* The line that joins a step to the next. */
.step:not(:last-child)::before {
  content: "";
  position: absolute;
  left: 11px;
  top: 28px;
  bottom: 4px;
  width: 2px;
  background: var(--border-strong);
}

.step:not(:last-child) {
  padding-bottom: 14px;
}

.marker {
  width: 24px;
  height: 24px;
  border-radius: 50%;
  display: flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
}

.marker svg {
  display: block;
  fill: currentcolor;
}

/* The pill's own two colors, swapped, so the pill, the marker and the word are one green (or red). */

.step.detected .marker {
  background: var(--chip-bad-fg);
  color: var(--chip-bad-bg);
}

.step.resolved .marker {
  background: var(--chip-ok-fg);
  color: var(--chip-ok-bg);
}

.step.waiting .marker {
  border: 2px dashed var(--text-faint);
}

.pulse {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--text-muted);
  animation: pulse 1.4s ease-in-out infinite;
}

@keyframes pulse {
  50% {
    opacity: 0.3;
  }
}

@media (prefers-reduced-motion: reduce) {
  .pulse {
    animation: none;
  }
}

.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  min-height: 24px;
}

.what {
  font-size: 14px;
  font-weight: 650;
}

.step.detected .what {
  color: var(--chip-bad-fg);
}

.step.resolved .what {
  color: var(--chip-ok-fg);
}

.step.waiting .what {
  color: var(--text-muted);
}

.at {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

/* Drawn as Catenary draws a message: its surface, plain text, the lines as sent. */
.preview {
  margin-top: 8px;
  padding: 9px 12px;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-sunken);
  font-size: 13.5px;
  line-height: 20px;
  display: flex;
  flex-direction: column;
  overflow-wrap: anywhere;
  /* A post is two lines (SATL-214): keep the line break, collapse the rest. */
  white-space: pre-line;
}

.more-line {
  color: var(--text-muted);
}

.older {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.toggle {
  align-self: flex-start;
  min-height: 32px;
  padding: 0;
  background: none;
  border: 0;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  color: var(--accent);
  cursor: pointer;
}

.folded {
  border: 1px solid var(--border);
  border-radius: 12px;
  overflow: hidden;
}

.row {
  display: grid;
  grid-template-columns: 130px minmax(0, 1fr) 90px 110px;
  gap: 12px;
  align-items: center;
  padding: 10px 14px;
  font-size: 13px;
}

.row + .row {
  border-top: 1px solid var(--border-faint);
}

.mono {
  font-family: var(--font-mono);
}

.name .muted {
  margin-left: 0.3em;
}

.muted {
  color: var(--text-muted);
}

/* Phone and Fold: the row is a name line with the rest beneath it. */
@media (max-width: 640px) {
  .row {
    grid-template-columns: auto minmax(0, 1fr);
  }

  .incident:not(.row) {
    padding: 14px;
  }

  /* Four labels do not fit a phone: keep the two that say when it was down. */
  .ticks span:first-child,
  .ticks span:last-child {
    display: none;
  }

  .ticks {
    justify-content: space-around;
  }
}
</style>
