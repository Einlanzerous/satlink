<script setup lang="ts">
import { computed } from "vue";
import type { DeliveryRow } from "@satlink/shared";
import { DASH, cellView, deployView, driftView } from "../../lib/delivery";
import Card from "../Card.vue";
import DeliveryChip from "./DeliveryChip.vue";

const props = defineProps<{ rows: DeliveryRow[]; now: number }>();

const lines = computed(() =>
  props.rows.map((r) => ({
    service: r.service,
    cells: [
      { env: "prod", ...cellView(r.prod) },
      { env: "dev", ...cellView(r.dev) },
    ],
    ...driftView(r.drift, props.now),
    deploy: deployView(r.lastDeploy, props.now),
  })),
);
</script>

<template>
  <Card class="versions" aria-label="Versions, prod and dev">
    <div class="card-head">
      <h2>Versions, prod and dev</h2>
      <span class="aside">sorted by attention, then longest wait</span>
    </div>
    <div class="scroll">
      <table class="delivery-table">
        <thead>
          <tr>
            <th scope="col" style="width: 18%">Service</th>
            <th scope="col" style="width: 20%">Prod</th>
            <th scope="col" style="width: 20%">Dev</th>
            <th scope="col" style="width: 14%">Releases ahead</th>
            <th scope="col" style="width: 10%">Waiting</th>
            <th scope="col" style="width: 18%">Last reported deploy</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="line in lines" :key="line.service" :data-service="line.service">
            <th scope="row">{{ line.service }}</th>
            <td v-for="cell in line.cells" :key="cell.env" :data-col="cell.env">
              <div class="pair">
                <DeliveryChip v-bind="cell.chip" />
                <span class="mono" :class="{ muted: cell.version === null }">{{
                  cell.version ?? DASH
                }}</span>
              </div>
            </td>
            <td class="mono" data-col="releases" :class="{ muted: line.releases.muted }">
              {{ line.releases.text }}
            </td>
            <td class="mono" data-col="waiting" :class="{ muted: line.waiting.muted }">
              {{ line.waiting.text }}
            </td>
            <td data-col="deploy">
              <div class="pair">
                <span class="age" :class="line.deploy.mark?.band">{{
                  line.deploy.mark?.label
                }}</span>
                <span class="mono muted">{{ line.deploy.text.text }}</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p class="note">
      {{ rows.length }} {{ rows.length === 1 ? "service" : "services" }}. A dash means there is no
      value: a version the ledger has not confirmed, or two it cannot compare. Neither is 0. A
      deploy time is what the deployer reported, one per service; it is marked amber from 30 days
      and red from 90, as a prompt to check for library and security updates.
    </p>
  </Card>
</template>

<style scoped src="./table.css"></style>

<style scoped>
/* One width whether marked or not, so the ages line up. */
.age {
  flex: 0 0 64px;
  width: 64px;
  text-align: center;
  font-size: 11px;
  font-weight: 700;
  border-radius: var(--radius-chip);
}

.age.amber,
.age.red {
  padding: 2px 0;
}

.age.amber {
  background: #ffb000;
  color: #1a1000;
}

.age.red {
  background: #c4141f;
  color: #ffffff;
}
</style>
