<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { BOX_RANGES, type BoxRange } from "@satlink/shared";
import { getBox } from "../api/client";
import AccessDenied from "../components/AccessDenied.vue";
import Card from "../components/Card.vue";
import ConnectionNote from "../components/ConnectionNote.vue";
import HeaderControls from "../components/HeaderControls.vue";
import ReloadButton from "../components/ReloadButton.vue";
import BackupsCard from "../components/box/BackupsCard.vue";
import BoxCharts from "../components/box/BoxCharts.vue";
import BoxTiles from "../components/box/BoxTiles.vue";
import ContainerCard from "../components/box/ContainerCard.vue";
import NotWiredBlock from "../components/box/NotWiredBlock.vue";
import RangeToggle from "../components/box/RangeToggle.vue";
import SensorsCard from "../components/box/SensorsCard.vue";
import StorageCard from "../components/box/StorageCard.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { RANGE_LABEL } from "../lib/box-page";
import { formatClock } from "../lib/format";

// The range lives in the URL (?range=) so a reload keeps it; anything else is 7 d.
const route = useRoute();
const router = useRouter();
const range = computed<BoxRange>({
  get: () => BOX_RANGES.find((r) => r === route.query.range) ?? "7d",
  set: (value) => void router.replace({ query: { ...route.query, range: value } }),
});

const polled = usePolled((signal) => getBox(range.value, signal), range);
const { data, notice, updatedAt, checkedAt, refresh } = polled;
const { renderFailed, failure, recovered } = useBoardFeedback(polled, range);
// The note stands over kept data, and alone for a lapsed sign-in with none to keep. With no data
// otherwise, the card below says it.
const noted = computed(
  () => notice.value === "signin" || (data.value !== null && !renderFailed.value),
);
</script>

<template>
  <div class="board">
    <HeaderControls>
      <RangeToggle v-model="range" :options="BOX_RANGES" :labels="RANGE_LABEL" />
    </HeaderControls>

    <div class="live" role="status">
      <ConnectionNote
        v-if="noted && failure !== null"
        class="pinned"
        :words="failure"
        :since="data !== null && !renderFailed ? updatedAt : null"
        :now="checkedAt"
      />
      <p v-else-if="recovered" class="recovered">Updates have resumed; the data is current.</p>
    </div>

    <AccessDenied v-if="notice === 'refused'" @retry="refresh" />
    <template v-else-if="data === null && notice === 'signin'" />
    <Card v-else-if="data === null && notice === 'none'" class="state" aria-busy="true">
      <p>Loading the box…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="Nothing to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
      <ReloadButton />
    </Card>
    <template v-else>
      <p v-if="updatedAt !== null" class="refreshed">
        Refreshed at {{ formatClock(updatedAt, checkedAt) }}
      </p>
      <BoxTiles :box="data" />
      <BoxCharts :box="data" />
      <div class="pair">
        <ContainerCard class="wide" :containers="data.containers" />
        <StorageCard class="side" :box="data" />
      </div>
      <div class="pair">
        <SensorsCard class="wide" :sensors="data.sensors" />
        <BackupsCard class="side" :backup="data.backup" />
      </div>
      <div class="unwired">
        <NotWiredBlock title="Network up and down" :reading="data.network" />
        <NotWiredBlock title="Disk I/O" :reading="data.diskIo" />
      </div>
      <p class="footnote">
        A reading that cannot be taken says why; it is never drawn as 0. Shaded chart area means no
        history yet; a break in a line is a time with no sample.
      </p>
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

.state p {
  margin: 0;
  color: var(--text-muted);
}

.live {
  display: contents;
}

.recovered {
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
  font-weight: 600;
  font-size: 13px;
}

.refreshed,
.footnote {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.pair {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}

.wide {
  flex: 999 1 560px;
}

.side {
  flex: 1 1 340px;
}

.unwired {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(300px, 100%), 1fr));
  gap: 20px;
  align-items: start;
}
</style>
