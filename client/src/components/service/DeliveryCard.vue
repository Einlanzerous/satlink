<script setup lang="ts">
import type { DeliveryPanel, DeployMarkers, Reading } from "@satlink/shared";
import { formatTime } from "../../lib/format";
import { DELIVERY_STATE_TEXT } from "../../lib/service";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";

// The ledger's view: each environment's own state word, the drift, and the deploys the reporter
// CLAIMED. A reported deploy is never labelled "deployed": nothing here observed it.
defineProps<{ delivery: Reading<DeliveryPanel>; deploys: Reading<DeployMarkers> }>();
</script>

<template>
  <Card title="Delivery" class="delivery">
    <ReadingView :reading="delivery">
      <template #value="{ value }">
        <ul class="envs">
          <li v-for="e in value.environments" :key="e.env">
            <span class="env">{{ e.env }}</span>
            <span class="state">{{ DELIVERY_STATE_TEXT[e.state] }}</span>
            <span class="mono">{{ e.version ?? "no version" }}</span>
            <span v-if="e.sha !== null" class="mono muted" :title="e.sha">{{
              e.sha.slice(0, 7)
            }}</span>
          </li>
          <li v-if="value.environments.length === 0" class="muted">
            The ledger tracks no environment for this service.
          </li>
        </ul>
        <ReadingView :reading="value.drift" compact>
          <template #value="{ value: drift }">
            <span v-if="drift.releasesAhead > 0" class="drift"
              >dev {{ drift.devVersion ?? "" }} is {{ drift.releasesAhead }} release{{
                drift.releasesAhead === 1 ? "" : "s"
              }}
              ahead</span
            >
            <span v-else class="muted">dev is in sync with prod</span>
          </template>
        </ReadingView>
      </template>
    </ReadingView>

    <h3>Reported deploys, last 24 h</h3>
    <ReadingView :reading="deploys">
      <template #value="{ value }">
        <ul v-if="value.markers.length > 0" class="markers">
          <li v-for="m in value.markers" :key="m.reportedAt">
            <span class="pin" aria-hidden="true" />
            <span class="mono">{{ formatTime(m.reportedAt) }}</span>
            <span class="muted">reported, not observed</span>
          </li>
        </ul>
        <span v-else class="muted">None reported in the last {{ value.windowHours }} h.</span>
      </template>
    </ReadingView>
  </Card>
</template>

<style scoped>
.delivery {
  flex: 1 1 340px;
}

ul {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 13px;
}

li {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 10px;
}

.env {
  font-weight: 600;
  min-width: 3em;
}

.mono {
  font-family: var(--font-mono);
  font-size: 12px;
}

.muted {
  font-size: 12px;
  color: var(--text-muted);
}

.drift {
  font-size: 12px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent);
}

h3 {
  margin: 4px 0 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.pin {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--state-info);
  align-self: center;
}
</style>
