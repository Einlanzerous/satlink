<script setup lang="ts">
import { computed } from "vue";
import { useRoute, useRouter } from "vue-router";
import { OVERVIEW_ENVS, type OverviewEnv, type ServiceEnvBlock } from "@satlink/shared";
import { getService, type ApiResult } from "../api/client";
import Card from "../components/Card.vue";
import AccessDenied from "../components/AccessDenied.vue";
import HeaderControls from "../components/HeaderControls.vue";
import EnvToggle from "../components/EnvToggle.vue";
import DevNotice from "../components/DevNotice.vue";
import ReadingView from "../components/ReadingView.vue";
import StatusChip from "../components/StatusChip.vue";
import ComparisonCard from "../components/service/ComparisonCard.vue";
import DeliveryCard from "../components/service/DeliveryCard.vue";
import PeopleCard from "../components/service/PeopleCard.vue";
import ServiceKpis from "../components/service/ServiceKpis.vue";
import TrafficCard from "../components/service/TrafficCard.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { formatClock } from "../lib/format";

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
// Only prod is read (see DevNotice), so the name alone decides when the data is dropped.
const key = computed(() => name.value ?? "");
const unknownName: ApiResult<never> = { ok: false, error: "not_found" };
const { data, error, loading, updatedAt, refresh } = usePolled(
  (signal) =>
    name.value === null ? Promise.resolve(unknownName) : getService(name.value, "prod", signal),
  key,
);
const { renderFailed, failure, recovered } = useBoardFeedback(data, error, key);

const blocks = computed<ServiceEnvBlock[]>(() =>
  data.value?.prod === undefined ? [] : [data.value.prod],
);
const unknown = computed(() => error.value === "not_found" && data.value === null);
</script>

<template>
  <div class="board">
    <nav class="crumbs" aria-label="Breadcrumb">
      <RouterLink to="/">Overview</RouterLink>
      <span aria-hidden="true">/</span>
      <span v-if="data !== null" aria-current="page">{{ data.name }}</span>
    </nav>

    <HeaderControls>
      <EnvToggle v-model="env" />
      <template v-if="env !== 'dev'">
        <span v-if="updatedAt !== null" class="updated">updated {{ formatClock(updatedAt) }}</span>
        <button type="button" class="refresh" @click="refresh">Refresh</button>
      </template>
    </HeaderControls>

    <DevNotice v-if="env !== 'prod' && error !== 'unauthorized'" :env="env" />

    <div v-if="env !== 'dev'" class="live" role="status">
      <p v-if="data !== null && failure !== null" class="stale-note">
        {{ failure }} Showing the last good data from
        {{ updatedAt !== null ? formatClock(updatedAt) : "earlier" }}: it may be out of date.
      </p>
      <p v-else-if="recovered" class="recovered">Updates have resumed; the data is current.</p>
    </div>

    <AccessDenied v-if="error === 'unauthorized'" @retry="refresh" />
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
    <Card v-else-if="loading && data === null" class="state" aria-busy="true">
      <p>Loading the service…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No service to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
    </Card>
    <div v-else class="data" :class="{ outdated: failure !== null }">
      <header class="head">
        <h2>{{ data.name }}</h2>
        <template v-for="b in blocks" :key="b.env">
          <span v-if="b.status.kind !== 'value'" class="lab">{{ b.env }} status</span>
          <ReadingView :reading="b.status" compact>
            <template #value="{ value }">
              <StatusChip :state="value.state" />
            </template>
          </ReadingView>
          <span v-if="b.identity.kind !== 'value'" class="lab">{{ b.env }} version</span>
          <ReadingView :reading="b.identity" compact>
            <template #value="{ value }">
              <span class="chip mono">
                {{ b.env }} {{ value.version ?? "no version reported" }}
                <span v-if="value.sha !== null" class="sha" :title="value.sha">{{
                  value.sha.slice(0, 7)
                }}</span>
              </span>
            </template>
          </ReadingView>
        </template>
      </header>

      <section v-for="b in blocks" :key="b.env" class="env" :data-env="b.env">
        <h3 class="env-title">{{ b.env }}</h3>
        <ServiceKpis :block="b" />
        <TrafficCard
          :block="b"
          :deploys="data.deploys"
          :title="`Requests and errors, last 24 h (${b.env})`"
        />
      </section>

      <div class="lower">
        <!-- Absent until both sides are read: with dev unread it could only say so. -->
        <ComparisonCard v-if="data.comparison.kind === 'value'" :comparison="data.comparison" />
        <DeliveryCard :delivery="data.delivery" :deploys="data.deploys" />
      </div>
      <PeopleCard :service="data.name" :people="data.people" />
    </div>
  </div>
</template>

<style scoped>
.board,
.data,
.env {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.crumbs {
  display: flex;
  gap: 8px;
  font-size: 13px;
  color: var(--text-muted);
}

.crumbs a,
.state a {
  color: var(--accent);
}

.updated {
  font-size: 13px;
  color: var(--text-muted);
  font-family: var(--font-mono);
}

.refresh {
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

h2 {
  margin: 0;
  font-size: 26px;
  letter-spacing: -0.02em;
  overflow-wrap: anywhere;
}

.chip {
  padding: 3px 9px;
  border-radius: var(--radius-chip);
  background: var(--track);
  font-size: 12px;
}

.lab {
  font-size: 12px;
  color: var(--text-muted);
}

.sha {
  color: var(--text-muted);
}

.mono {
  font-family: var(--font-mono);
}

.env-title {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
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

.stale-note {
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  background: var(--chip-warn-bg);
  color: var(--chip-warn-fg);
  font-weight: 600;
  font-size: 13px;
}

/* Last good data after a failed refresh: flagged by the note above and a dashed edge, never
   dimmed, because dimming text drops it below AA contrast exactly when it matters. */
.outdated {
  outline: 2px dashed var(--chip-warn-fg);
  outline-offset: 6px;
  border-radius: var(--radius-card);
}

.lower {
  display: flex;
  flex-wrap: wrap;
  gap: 20px;
  align-items: flex-start;
}
</style>
