<script setup lang="ts">
import type { BoxCard } from "@satlink/shared";
import { BACKUP_TEXT } from "../lib/box";
import { formatBytes, formatDuration, formatTime } from "../lib/format";
import Card from "./Card.vue";
import MeterBar from "./MeterBar.vue";
import ReadingView from "./ReadingView.vue";
import StorageTile from "./StorageTile.vue";

defineProps<{ box: BoxCard }>();

// The card is a glance, not a table: the biggest users, the rest counted.
const CONTAINER_ROWS = 8;
</script>

<template>
  <Card class="box" title="The box">
    <StorageTile :disks="box.disks" />

    <div class="item">
      <div class="head">
        <span class="label">Host memory</span>
        <ReadingView :reading="box.memory">
          <template #value="{ value }">
            <span class="mono"
              >{{ formatBytes(value.usedBytes) }} / {{ formatBytes(value.totalBytes) }}</span
            >
          </template>
        </ReadingView>
      </div>
      <MeterBar
        v-if="box.memory.kind === 'value'"
        :fraction="box.memory.value.usedBytes / box.memory.value.totalBytes"
        label="Host memory used"
      />
    </div>

    <div class="item">
      <div class="head"><span class="label">GPU memory</span></div>
      <ReadingView :reading="box.gpu">
        <template #value="{ value }">
          <div v-for="card in value.cards" :key="card.card" class="card-line">
            <span class="mono"
              >{{ card.card }}: {{ formatBytes(card.usedBytes) }} /
              {{ formatBytes(card.totalBytes) }}</span
            >
            <MeterBar :fraction="card.usedBytes / card.totalBytes" :label="`${card.card} used`" />
          </div>
        </template>
      </ReadingView>
    </div>

    <div class="item">
      <div class="head"><span class="label">Backups</span></div>
      <ReadingView :reading="box.backup">
        <template #value="{ value }">
          <ul class="backups">
            <li v-for="d in value.destinations" :key="d.destination">
              <span class="mono">{{ d.destination }}</span>
              <span class="pill" :class="`tone-${BACKUP_TEXT[d.result].tone}`">{{
                BACKUP_TEXT[d.result].label
              }}</span>
              <span class="note">
                <template v-if="d.lastSuccessAt !== null && d.ageS !== null"
                  >last success {{ formatDuration(d.ageS) }} ago ({{
                    formatTime(d.lastSuccessAt)
                  }})</template
                >
                <template v-else>never succeeded</template>
              </span>
            </li>
          </ul>
        </template>
      </ReadingView>
    </div>

    <div class="item">
      <div class="head"><span class="label">Container memory</span></div>
      <ReadingView :reading="box.containerMemory">
        <template #value="{ value }">
          <ul class="containers">
            <li v-for="c in value.containers.slice(0, CONTAINER_ROWS)" :key="c.name">
              <span class="mono name" :title="c.name">{{ c.name }}</span>
              <span class="mono usage"
                >{{ formatBytes(c.usedBytes)
                }}<template v-if="c.limitBytes !== null">
                  / {{ formatBytes(c.limitBytes) }}</template
                ><template v-else> (no limit)</template></span
              >
              <MeterBar
                v-if="c.limitBytes !== null"
                :fraction="Math.min(1, c.usedBytes / c.limitBytes)"
                :label="`${c.name} memory used`"
              />
            </li>
            <li v-if="value.containers.length > CONTAINER_ROWS" class="note">
              and {{ value.containers.length - CONTAINER_ROWS }} more
            </li>
          </ul>
        </template>
      </ReadingView>
    </div>
  </Card>
</template>

<style scoped>
.box {
  flex: 1 1 340px;
  gap: 16px;
}

.item {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.head {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 4px 8px;
}

.label {
  font-size: 13px;
  font-weight: 600;
}

.mono {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.note {
  font-size: 12px;
  color: var(--text-muted);
}

.card-line {
  display: flex;
  flex-direction: column;
  gap: 4px;
  width: 100%;
}

.backups {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: 100%;
}

.backups li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
}

.containers {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  width: 100%;
}

.containers li {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 2px 8px;
}

/* A CI container name is a long hash plus an image reference: the name gives way, the
   memory figure and its "(no limit)" label never do. */
.containers .name {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.containers .usage {
  white-space: nowrap;
}

.containers li > :nth-child(3) {
  grid-column: 1 / -1;
}

.pill {
  font-size: 12px;
  font-weight: 600;
  padding: 1px 8px;
  border-radius: var(--radius-chip);
}

.tone-ok {
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
}

.tone-warn {
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
}

.tone-bad {
  background: var(--chip-bad-bg);
  color: var(--chip-bad-fg);
}

.tone-neutral {
  background: var(--chip-neutral-bg);
  color: var(--chip-neutral-fg);
}
</style>
