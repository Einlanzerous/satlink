<script setup lang="ts">
import type { AlertsResponse } from "@satlink/shared";
import { eventLabel, incidentDuration, postMark, signalText } from "../../lib/alerts";
import { formatTime } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import ToneChip from "./ToneChip.vue";

// Satlink's own record of each incident and what became of the message about it. It is not a copy
// of the Catenary conversation (the design's thread panel): nothing here is read back from Catenary.
defineProps<{
  incidents: AlertsResponse["incidents"];
  evaluator: AlertsResponse["evaluator"];
  more: boolean;
  now: number;
}>();
</script>

<template>
  <Card class="incidents" aria-label="Incidents">
    <div class="head">
      <div>
        <h2>Incidents and their posts</h2>
        <p class="sub">Triggered ones first. Satlink's own record, not Catenary's conversation.</p>
      </div>
      <p class="detect" data-detection>
        <ReadingView :reading="evaluator">
          <template #value="{ value }">
            <ToneChip tone="ok" label="Detecting" />
            <span class="count">{{ value.open }} triggered</span>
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
        v-for="i in incidents"
        :key="i.id"
        class="incident"
        :data-state="i.state"
        :data-subject="i.subject"
      >
        <div class="top">
          <ToneChip
            column="status"
            :tone="i.state === 'open' ? 'bad' : 'ok'"
            :label="i.state === 'open' ? 'Triggered' : 'Resolved'"
          />
          <strong class="subject">{{ i.subject }}</strong>
          <span class="when">
            {{ formatTime(i.openedAt) }}
            · {{ i.state === "open" ? "down for" : "lasted" }} {{ incidentDuration(i, now) }}
          </span>
        </div>
        <p class="signal">Seen by {{ signalText(i.signal) }}.</p>
        <ul class="events">
          <li v-for="e in i.events" :key="e.kind" class="event" :data-kind="e.kind">
            <div class="line">
              <span class="what">{{ eventLabel(e.kind) }}</span>
              <span class="at">{{ formatTime(e.at) }}</span>
              <ToneChip
                column="status"
                :tone="postMark(e.post).tone"
                :label="postMark(e.post).label"
                :unknown="e.post.kind === 'owed'"
              />
              <span class="detail">{{ postMark(e.post).detail }}</span>
            </div>
            <p class="text">{{ e.text }}</p>
          </li>
        </ul>
      </li>
    </ol>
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
  font-size: 16px;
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

.stopped {
  font-size: 12px;
  line-height: 1.45;
  padding: 8px 10px;
  border-radius: var(--radius-item);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.list,
.events {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.list {
  gap: 14px;
}

.incident {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 14px;
  border-top: 1px solid var(--border-faint);
}

.incident:first-child {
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
