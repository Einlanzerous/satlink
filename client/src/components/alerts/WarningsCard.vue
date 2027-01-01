<script setup lang="ts">
import type { AlertsResponse } from "@satlink/shared";
import {
  endingMark,
  endingText,
  postMark,
  problemWords,
  warningMark,
  watchedMark,
  type WarningMark,
} from "../../lib/alerts";
import { formatDuration, formatTime } from "../../lib/format";
import Card from "../Card.vue";
import ToneChip from "./ToneChip.vue";

// Warnings (SATL-193): a service that is up, with an optional feature it reports on saying it is
// misconfigured. Their own group, apart from the outages and not counted in the open-alerts figure.
// A warning that cannot be confirmed now is said so in words, and is never drawn as fine.
defineProps<{
  warnings: AlertsResponse["warnings"];
  now: number;
}>();

const mark = (m: WarningMark) => ({ tone: m.tone, label: m.label, unknown: m.unknown });
</script>

<template>
  <Card class="warnings" aria-label="Warnings">
    <div>
      <h2>Warnings</h2>
      <p class="sub">
        The service is up and healthy; an optional feature it reports on says it is misconfigured.
        Not counted as an open alert.
      </p>
    </div>

    <ul class="watched" aria-label="Watched features">
      <li v-for="w in warnings.watched" :key="`${w.service}/${w.feature}`" data-watched>
        <span class="name">{{ w.service }} · {{ w.feature }}</span>
        <ToneChip column="status" v-bind="mark(watchedMark(w, now))" />
        <span class="detail">{{ watchedMark(w, now).detail }}</span>
      </li>
    </ul>

    <p v-if="warnings.incidents.length === 0" class="empty" data-warnings-empty>
      No warning is open or recorded. One opens when a watched feature reports a problem on 3 checks
      in a row.
    </p>
    <ol v-else class="list">
      <li
        v-for="w in warnings.incidents"
        :key="w.id"
        class="warning"
        :data-state="w.state"
        :data-warning="`${w.service}/${w.feature}`"
      >
        <div class="top">
          <ToneChip
            v-if="w.state === 'open' && w.reading !== null"
            column="status"
            v-bind="mark(warningMark(w.reading, now))"
          />
          <ToneChip v-else-if="w.ending !== null" column="status" v-bind="endingMark(w.ending)" />
          <strong class="subject">{{ w.service }} · {{ w.feature }}</strong>
          <span class="when">
            {{ formatTime(w.openedAt) }}
            · {{ w.state === "open" ? "warning for" : "lasted" }}
            {{
              formatDuration(
                Math.max(
                  0,
                  ((w.resolvedAt === null ? now : Date.parse(w.resolvedAt)) -
                    Date.parse(w.openedAt)) /
                    1000,
                ),
              )
            }}
          </span>
        </div>
        <template v-if="w.state === 'open' && w.reading !== null">
          <p class="detail" data-reading>{{ warningMark(w.reading, now).detail }}</p>
          <p v-if="w.reading.kind === 'reading'" class="problems" data-problems>
            {{ problemWords(w.reading) }}
          </p>
        </template>
        <p v-else-if="w.ending !== null" class="detail" data-ending>{{ endingText(w.ending) }}</p>
        <ul class="events">
          <li v-for="e in w.events" :key="e.kind" class="event" :data-kind="e.kind">
            <div class="line">
              <span class="what">{{
                e.kind === "detected" ? "Warned" : w.ending === "retired" ? "Closed" : "Cleared"
              }}</span>
              <span class="at">{{ formatTime(e.at) }}</span>
              <ToneChip
                plain
                :tone="postMark(e.post).tone"
                :label="postMark(e.post).label"
                :unknown="postMark(e.post).label === 'Waiting to post'"
                :href="postMark(e.post).href"
                :name="postMark(e.post).hrefName"
              />
              <span class="detail">{{ postMark(e.post).detail }}</span>
            </div>
            <p class="text">{{ e.text }}</p>
          </li>
        </ul>
      </li>
    </ol>
    <p v-if="warnings.more" class="detail" data-more>Older warnings exist and are not listed.</p>
  </Card>
</template>

<style scoped>
h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

p {
  margin: 0;
}

.sub,
.detail,
.empty {
  font-size: 12px;
  color: var(--text-muted);
}

.empty {
  font-size: 13px;
  line-height: 1.5;
}

.watched,
.list,
.events {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.watched {
  gap: 8px;
}

.watched li {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 10px;
  padding: 8px 10px;
  border: 1px solid var(--border-faint);
  border-radius: var(--radius-item);
  background: var(--surface-subtle);
}

.name {
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.list {
  gap: 14px;
}

.warning {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 14px;
  border-top: 1px solid var(--border-faint);
}

.warning:first-child {
  padding-top: 0;
  border-top: 0;
}

.top {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px 10px;
}

.subject {
  font-size: 14px;
  overflow-wrap: anywhere;
}

.when {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.problems {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.events {
  gap: 10px;
  margin-top: 4px;
}

.event {
  padding: 8px 10px;
  border: 1px solid var(--border-faint);
  border-radius: var(--radius-item);
  background: var(--surface-subtle);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.line {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  font-size: 12px;
}

.what {
  min-width: 68px;
  font-weight: 700;
}

/* As wide as a dated time ("28 Dec 22:33"), so the chips line up under each other. */
.at {
  min-width: 12ch;
  font-family: var(--font-mono);
  color: var(--text-muted);
}

.text {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  color: var(--text-muted);
  overflow-wrap: anywhere;
  /* A post is two lines (SATL-214): keep the line break, collapse the rest. */
  white-space: pre-line;
}
</style>
