<script setup lang="ts">
import { computed, ref } from "vue";
import { getDelivery } from "../api/client";
import AccessDenied from "../components/AccessDenied.vue";
import Card from "../components/Card.vue";
import ConnectionNote from "../components/ConnectionNote.vue";
import KpiTile from "../components/KpiTile.vue";
import ReadingView from "../components/ReadingView.vue";
import ReloadButton from "../components/ReloadButton.vue";
import AttentionCard from "../components/delivery/AttentionCard.vue";
import VersionsCard from "../components/delivery/VersionsCard.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { aheadTile, attentionTile, deploysTile, waitTile } from "../lib/delivery";
import { formatTime } from "../lib/format";
import { staleAsOf } from "../lib/reading";

const key = ref("delivery");
const polled = usePolled(getDelivery, key);
const { data, notice, updatedAt, checkedAt, refresh } = polled;

const { renderFailed, failure } = useBoardFeedback(polled, key);
const noted = computed(
  () => notice.value === "signin" || (data.value !== null && !renderFailed.value),
);

const staleAt = computed(() => {
  const asOf = data.value === null ? null : staleAsOf(data.value.board);
  return asOf === null ? null : formatTime(asOf);
});

/** The board's figures, only when the reading is a measurement. */
const shown = computed(() => {
  const board = data.value?.board;
  if (data.value === null || board?.kind !== "value") return null;
  const now = Date.parse(data.value.generatedAt);
  const value = board.value;
  return {
    now,
    value,
    tiles: [
      { label: "Dev ahead of prod", ...aheadTile(value) },
      { label: "Longest wait", ...waitTile(value, now) },
      { label: "Need attention", ...attentionTile(value) },
      { label: "Deploys reported, 24 h", ...deploysTile(value, now) },
    ],
  };
});
</script>

<template>
  <div class="board">
    <p class="lede">
      From Switchyard's delivery ledger.
      <span v-if="staleAt !== null" class="stale-mark">stale, as of {{ staleAt }}</span>
    </p>

    <div class="live" role="status">
      <ConnectionNote
        v-if="noted && failure !== null"
        class="pinned"
        :words="failure"
        :since="data !== null && !renderFailed ? updatedAt : null"
        :now="checkedAt"
      />
    </div>

    <AccessDenied v-if="notice === 'refused'" @retry="refresh" />
    <template v-else-if="data === null && notice === 'signin'" />
    <Card v-else-if="data === null && notice === 'none'" class="state" aria-busy="true">
      <p>Loading the delivery ledger…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No delivery to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
      <ReloadButton />
    </Card>
    <!-- Every kind but a value: said in words, with no tile and no table. -->
    <Card v-else-if="shown === null" class="state" title="No delivery to show">
      <ReadingView :reading="data.board" />
    </Card>
    <template v-else>
      <div class="tiles">
        <KpiTile v-for="tile in shown.tiles" :key="tile.label" :label="tile.label">
          <p class="figure">
            <span class="big">{{ tile.figure }}</span>
            <span class="unit">{{ tile.unit }}</span>
          </p>
          <p class="tile-note" :class="{ alert: tile.alert }">{{ tile.note }}</p>
        </KpiTile>
      </div>
      <AttentionCard :items="shown.value.attention" :now="shown.now" />
      <VersionsCard :rows="shown.value.rows" :now="shown.now" />
      <p class="foot">Read-only: promoting stays in Switchyard and the Actions tab.</p>
    </template>
  </div>
</template>

<style scoped>
.board {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.live {
  display: contents;
}

.lede,
.state p,
.foot,
.figure,
.tile-note {
  margin: 0;
}

.lede,
.state p {
  font-size: 13px;
  color: var(--text-muted);
}

.stale-mark {
  font-size: 11px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: var(--radius-chip);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
  white-space: nowrap;
}

.tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
  gap: 20px;
}

.figure {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
}

.big {
  font-family: var(--font-mono);
  font-size: 32px;
  font-weight: 500;
}

.unit,
.tile-note {
  font-size: 13px;
  color: var(--text-muted);
}

.tile-note {
  font-size: 12px;
}

.tile-note.alert {
  color: var(--chip-bad-fg);
}

.foot {
  font-size: 12px;
  color: var(--text-faint);
}
</style>
