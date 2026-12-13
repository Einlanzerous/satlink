<script setup lang="ts">
import type { BoxResponse } from "@satlink/shared";
import { BACKUP_TEXT } from "../../lib/box";
import { formatDuration, formatTime } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";

defineProps<{ backup: BoxResponse["backup"] }>();
</script>

<template>
  <Card class="backups" title="Backups">
    <ReadingView :reading="backup">
      <template #value="{ value }">
        <ul>
          <li v-for="d in value.destinations" :key="d.destination">
            <span class="chip" :class="`tone-${BACKUP_TEXT[d.result].tone}`">{{
              BACKUP_TEXT[d.result].label
            }}</span>
            <span class="what">
              <span class="name">{{ d.destination }}</span>
              <span class="when">
                <template v-if="d.lastSuccessAt !== null && d.ageS !== null">
                  last success {{ formatDuration(d.ageS) }} ago, {{ formatTime(d.lastSuccessAt) }}
                </template>
                <template v-else>never succeeded</template>
              </span>
            </span>
          </li>
        </ul>
      </template>
    </ReadingView>
  </Card>
</template>

<style scoped>
ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

li {
  display: grid;
  grid-template-columns: 112px 1fr;
  align-items: center;
  gap: 10px;
}

.chip {
  text-align: center;
  font-size: 11px;
  font-weight: 700;
  padding: 2px 6px;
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

.what {
  display: flex;
  flex-direction: column;
  min-width: 0;
}

.name {
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.when {
  font-size: 12px;
  color: var(--text-muted);
}
</style>
