<script setup lang="ts">
import { computed, ref } from "vue";
import { getAlerts } from "../api/client";
import AccessDenied from "../components/AccessDenied.vue";
import Card from "../components/Card.vue";
import ConnectionNote from "../components/ConnectionNote.vue";
import ReloadButton from "../components/ReloadButton.vue";
import ChannelCards from "../components/alerts/ChannelCards.vue";
import SummaryStrip from "../components/alerts/SummaryStrip.vue";
import IncidentsCard from "../components/alerts/IncidentsCard.vue";
import RulesCard from "../components/alerts/RulesCard.vue";
import WarningsCard from "../components/alerts/WarningsCard.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";

const key = ref("alerts");
const polled = usePolled(getAlerts, key);
const { data, notice, updatedAt, checkedAt, refresh } = polled;

const { renderFailed, failure } = useBoardFeedback(polled, key);
const noted = computed(
  () => notice.value === "signin" || (data.value !== null && !renderFailed.value),
);
const now = computed(() => (data.value === null ? 0 : Date.parse(data.value.generatedAt)));
</script>

<template>
  <div class="board">
    <p class="lede">
      Who hears what, through which door, and what happens when the door is the thing that is
      broken.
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
      <p>Loading the alerts…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No alerts to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
      <ReloadButton />
    </Card>
    <template v-else>
      <SummaryStrip :data="data" :now="now" />
      <ChannelCards :channels="data.channels" />
      <div class="columns">
        <div class="main">
          <IncidentsCard
            :incidents="data.incidents"
            :evaluator="data.evaluator"
            :more="data.moreIncidents"
            :now="now"
            :recovery-checks="data.summary.recoveryChecks"
          />
          <WarningsCard :warnings="data.warnings" :now="now" />
        </div>
        <RulesCard class="side" :rules="data.rules" />
      </div>
      <p class="foot">Read-only: acknowledging a post and sending a test post are not offered.</p>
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
.foot {
  margin: 0;
}

.lede,
.state p {
  font-size: 13px;
  color: var(--text-muted);
}

.columns {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}

.side {
  flex: 1 1 300px;
}

.main {
  flex: 999 1 480px;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

.foot {
  font-size: 12px;
  color: var(--text-faint);
}
</style>
