<script setup lang="ts">
import { computed, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { OVERVIEW_ENVS, type OverviewEnv, type ServiceRange } from "@satlink/shared";
import { getService, type ApiResult } from "../api/client";
import Card from "../components/Card.vue";
import AccessDenied from "../components/AccessDenied.vue";
import ConnectionNote from "../components/ConnectionNote.vue";
import ReloadButton from "../components/ReloadButton.vue";
import DevNotice from "../components/DevNotice.vue";
import ComparisonCard from "../components/service/ComparisonCard.vue";
import DeliveryCard from "../components/service/DeliveryCard.vue";
import PeopleCard from "../components/service/PeopleCard.vue";
import ServiceHead from "../components/service/ServiceHead.vue";
import ServiceKpis from "../components/service/ServiceKpis.vue";
import ServicePracticesCard from "../components/service/ServicePracticesCard.vue";
import TrafficCard from "../components/service/TrafficCard.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { chartState, serviceRangeOf } from "../lib/service";

// The name comes from the URL, so it is a request parameter and nothing else: checked against
// the shape of a service name before it is sent (encoded by getService), and never written into
// the page as anything but text. A name that fails the check is "unknown" with no request made.
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

const route = useRoute();
const name = computed(() => {
  const raw = route.params.name;
  return typeof raw === "string" && NAME.test(raw) ? raw : null;
});

// The env lives in the URL (?env=) so a reload keeps Dev or Both; anything else is prod.
const router = useRouter();
const env = computed<OverviewEnv>({
  get: () => OVERVIEW_ENVS.find((e) => e === route.query.env) ?? "prod",
  set: (value) => void router.replace({ query: { ...route.query, env: value } }),
});
// The chart's range lives in the URL (?range=) too; anything else is 24 h. It is NOT in the polled
// key: a range change reads again and keeps the page (the tiles, the cards and this control), and
// only the plot waits for its own answer (lib/service.ts `chartState`).
const range = computed<ServiceRange>({
  get: () => serviceRangeOf(route.query.range),
  set: (value) => void router.replace({ query: { ...route.query, range: value } }),
});
// Only prod is read (see DevNotice), so the name alone decides when the data is dropped.
const key = computed(() => name.value ?? "");
const unknownName: ApiResult<never> = { ok: false, error: "not_found" };
const polled = usePolled(
  (signal) =>
    name.value === null
      ? Promise.resolve(unknownName)
      : getService(name.value, "prod", range.value, signal),
  key,
);
const { data, error, notice, updatedAt, checkedAt, refresh, reread } = polled;
watch(range, reread);
const { renderFailed, failure, recovered } = useBoardFeedback(polled, key);
// The note stands over kept data, and alone for a lapsed sign-in with none to keep. With no data
// otherwise, the card below says it.
const noted = computed(
  () => notice.value === "signin" || (data.value !== null && !renderFailed.value),
);

const unknown = computed(() => error.value === "not_found" && data.value === null);
// The heading names a service only from an answer, and never behind a 403.
const heading = computed(() => (notice.value === "refused" ? null : (data.value?.name ?? null)));
// The answer whose readings the page may draw: none under Dev, behind a 403, or once unreadable.
const shown = computed(() =>
  env.value === "dev" || notice.value === "refused" || renderFailed.value ? null : data.value,
);
</script>

<template>
  <div class="board">
    <ServiceHead
      v-model:env="env"
      :name="heading"
      :prod="shown?.prod ?? null"
      :comparison="shown?.comparison ?? null"
    />

    <DevNotice v-if="env !== 'prod' && notice !== 'refused'" :env="env" />

    <div v-if="env !== 'dev' || notice === 'signin'" class="live" role="status">
      <ConnectionNote
        v-if="noted && failure !== null"
        class="pinned"
        :words="failure"
        :since="data !== null && !renderFailed && env !== 'dev' ? updatedAt : null"
        :now="checkedAt"
      />
      <p v-else-if="recovered" class="recovered">Updates have resumed; the data is current.</p>
    </div>

    <AccessDenied v-if="notice === 'refused'" @retry="refresh" />
    <template v-else-if="env === 'dev'" />
    <Card v-else-if="unknown" class="state" title="Unknown service">
      <p role="alert">
        {{
          name === null
            ? "That is not a valid service name."
            : "The Satlink server has no service by this name."
        }}
        <RouterLink to="/">Back to the Overview</RouterLink>
      </p>
    </Card>
    <template v-else-if="data === null && notice === 'signin'" />
    <Card v-else-if="data === null && notice === 'none'" class="state" aria-busy="true">
      <p>Loading the service…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No service to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
      <p v-if="range !== '24h'">
        <RouterLink :to="{ query: { ...route.query, range: '24h' } }"
          >Show the last 24 h</RouterLink
        >
      </p>
      <ReloadButton />
    </Card>
    <div v-else-if="data !== null" class="data">
      <ServiceKpis
        v-if="data.prod !== undefined"
        :block="data.prod"
        :service="data.name"
        :people="data.people"
      />
      <Card v-else class="state" title="No prod reading">
        <p>
          The server sent no prod block for this service, so there is no availability, latency or
          traffic to show.
        </p>
      </Card>

      <!-- Two columns that each stack on their own. In one column the wrappers dissolve and the
           cards take the design's order (plot, comparison, people, delivery, practices). -->
      <div class="columns">
        <div class="wide">
          <TrafficCard
            v-if="data.prod !== undefined"
            v-model:range="range"
            class="traffic"
            :block="data.prod"
            :chart-deploys="data.chartDeploys"
            :chart-window="data.chartWindow"
            :state="chartState(data, range, notice !== 'none')"
            :failure="failure"
          />
          <PeopleCard class="people" :service="data.name" />
        </div>
        <div class="side">
          <!-- Absent until both sides are read: with dev unread it could only say so. -->
          <ComparisonCard
            v-if="data.comparison.kind === 'value'"
            class="comparison"
            :comparison="data.comparison"
          />
          <DeliveryCard class="delivery" :delivery="data.delivery" :deploys="data.deploys" />
          <ServicePracticesCard class="practices" :service="data.name" />
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.board,
.data,
.columns,
.wide,
.side {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.state a {
  color: var(--accent);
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

/* The design's two columns: the wide one takes the room, the side one holds 380 px. Heights are
   the content's, and no card waits for its neighbour's. */
.data {
  container-type: inline-size;
}

.columns {
  flex-direction: row;
  align-items: flex-start;
}

.wide {
  flex: 1 1 0;
}

.side {
  flex: 0 0 380px;
}

/* Below the design's 560 px wide column plus the gap and the side column there is one column. */
@container (max-width: 959.98px) {
  .columns {
    flex-direction: column;
    align-items: stretch;
  }

  .wide,
  .side {
    display: contents;
  }

  .comparison {
    order: 1;
  }

  .people {
    order: 2;
  }

  .delivery {
    order: 3;
  }

  .practices {
    order: 4;
  }
}
</style>
