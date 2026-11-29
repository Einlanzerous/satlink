<script setup lang="ts">
import { computed } from "vue";
import type { EnvBlock, OverviewEnv, ServiceRow } from "@satlink/shared";
import { formatDuration, scaleLatency } from "../lib/format";
import Card from "./Card.vue";
import DayCells from "./DayCells.vue";
import ReadingView from "./ReadingView.vue";
import StatusChip from "./StatusChip.vue";

const props = withDefaults(
  defineProps<{ services: ServiceRow[]; env: OverviewEnv; generatedAt: string; title?: string }>(),
  { title: "Services" },
);

interface Line {
  key: string;
  row: ServiceRow;
  block: EnvBlock;
}

// One line per environment face: `both` shows a service's prod and dev on adjacent lines.
const lines = computed<Line[]>(() =>
  props.services.flatMap((row) =>
    [row.prod, row.dev]
      .filter((b): b is EnvBlock => b !== undefined)
      .map((block) => ({ key: `${row.name}/${block.env}`, row, block })),
  ),
);

// The coverage text is the API's, printed once in full; each cell carries the short form.
const coverage = computed(() => lines.value[0]?.block.coverage ?? null);

// not_comparable means dev is simply not observed for this service: the absence of a chip says so,
// where a label on every such row would be noise. Any other reason is a real fault and is drawn.
function showDevChip(block: EnvBlock, row: ServiceRow): boolean {
  return (
    block.env === "prod" &&
    !(row.devChip.kind === "unavailable" && row.devChip.reason === "not_comparable")
  );
}

// Restarts and uptime come from the same Docker source: when both are unavailable for the same
// reason, one reading says it once instead of two tall blocks.
function sharedGap(block: EnvBlock): EnvBlock["restarts"] | null {
  const { restarts: r, startedAt: s } = block;
  return r.kind === "unavailable" && s.kind === "unavailable" && r.reason === s.reason ? r : null;
}

function uptime(startedAt: string): string {
  return formatDuration((Date.parse(props.generatedAt) - Date.parse(startedAt)) / 1000);
}
</script>

<template>
  <Card class="services" :title="title">
    <p class="legend">
      Bars: last 24 h, one cell per hour; a dashed cell is an hour with no probe, never a good one.
    </p>
    <p v-if="lines.length === 0" class="empty">No services are registered yet.</p>
    <p v-else class="hint">Scroll the table sideways for more columns.</p>
    <div v-if="lines.length > 0" class="scroll">
      <table>
        <thead>
          <tr>
            <th>Service</th>
            <th>Status</th>
            <th>Version</th>
            <th>p95</th>
            <th>Requests</th>
            <th>Restarts / uptime</th>
            <th>24 h</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="{ key, row, block } in lines" :key="key">
            <th scope="row" class="name">
              <RouterLink :to="{ name: 'service', params: { name: row.name } }" class="link">{{
                row.name
              }}</RouterLink>
              <span v-if="env === 'both'" class="env-tag">{{ block.env }}</span>
            </th>
            <td>
              <ReadingView :reading="block.status">
                <template #value="{ value }">
                  <StatusChip :state="value.state" />
                  <span v-if="value.cause !== null" class="muted">{{ value.cause }}</span>
                </template>
              </ReadingView>
            </td>
            <td>
              <ReadingView :reading="block.identity">
                <template #value="{ value }">
                  <span class="mono">{{ value.version ?? "no version reported" }}</span>
                  <span v-if="value.sha !== null" class="mono muted" :title="value.sha">{{
                    value.sha.slice(0, 7)
                  }}</span>
                </template>
              </ReadingView>
              <ReadingView
                v-if="showDevChip(block, row)"
                :reading="row.devChip"
                compact
                class="chip"
              >
                <template #value="{ value }">
                  <span v-if="value.releasesAhead > 0" class="ahead">
                    dev {{ value.devVersion ?? "ahead" }} ahead
                  </span>
                </template>
              </ReadingView>
            </td>
            <td>
              <ReadingView :reading="block.p95">
                <template #value="{ value }">
                  <span class="mono"
                    >{{ scaleLatency(value.ms).value }} {{ scaleLatency(value.ms).unit }}</span
                  >
                  <span class="muted">worst of last {{ value.windowMinutes }} min</span>
                </template>
              </ReadingView>
              <span class="cov" :title="block.coverage">Traefik-routed only</span>
            </td>
            <td>
              <ReadingView :reading="block.requestRate">
                <template #value="{ value }">
                  <span class="mono">{{ Math.round(value.perMinute * 10) / 10 }} / min</span>
                  <span class="muted">mean of last {{ value.windowMinutes }} min</span>
                </template>
              </ReadingView>
              <span class="cov" :title="block.coverage">Traefik-routed only</span>
            </td>
            <td>
              <ReadingView v-if="sharedGap(block) !== null" :reading="block.restarts" />
              <template v-else>
                <ReadingView :reading="block.restarts">
                  <template #value="{ value }">
                    <span class="mono">{{ value }} restarts</span>
                  </template>
                </ReadingView>
                <ReadingView :reading="block.startedAt">
                  <template #value="{ value }">
                    <span class="muted">up {{ uptime(value) }}</span>
                  </template>
                </ReadingView>
              </template>
            </td>
            <td><DayCells :cells="block.series24h" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="coverage !== null" class="footnote">Requests and p95: {{ coverage }}</p>
    <slot name="footer" />
  </Card>
</template>

<style scoped>
.services {
  flex: 999 1 640px;
  padding-inline: 0;
  overflow: hidden;
}

.services > :not(.scroll) {
  margin-inline: 18px;
}

.legend,
.footnote,
.empty {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.empty {
  padding: 12px 0;
}

/* Scroll shadows: an edge fades in on the side that has more to scroll to. */
.scroll {
  overflow-x: auto;
  background:
    linear-gradient(to right, var(--surface) 30%, transparent) left center / 28px 100% no-repeat
      local,
    linear-gradient(to left, var(--surface) 30%, transparent) right center / 28px 100% no-repeat
      local,
    radial-gradient(farthest-side at 0 50%, rgb(0 0 0 / 0.25), transparent) left center / 12px 100%
      no-repeat scroll,
    radial-gradient(farthest-side at 100% 50%, rgb(0 0 0 / 0.25), transparent) right center / 12px
      100% no-repeat scroll;
}

.hint {
  display: none;
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

@media (max-width: 900px) {
  .hint {
    display: block;
  }
}

table {
  width: 100%;
  min-width: 880px;
  border-collapse: collapse;
}

th,
td {
  padding: 10px 12px;
  text-align: left;
  vertical-align: top;
  border-bottom: 1px solid var(--border-faint);
}

th:first-child,
td:first-child {
  padding-left: 18px;
}

thead th {
  background: var(--surface-sunken);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  border-block: 1px solid var(--border-faint);
}

tbody td {
  display: table-cell;
}

td > .reading {
  display: flex;
}

.name {
  white-space: nowrap;
  font-size: 14px;
  font-weight: 600;
}

.link {
  color: var(--accent);
  text-decoration: none;
}

.link:hover {
  text-decoration: underline;
}

.env-tag {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 5px;
  margin-left: 6px;
  background: var(--track);
  color: var(--text-muted);
}

.mono {
  font-family: var(--font-mono);
  font-size: 13px;
}

.muted {
  font-size: 12px;
  color: var(--text-muted);
}

.cov {
  display: block;
  font-size: 11px;
  color: var(--text-faint);
}

.chip {
  margin-top: 4px;
}

.ahead {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent);
  white-space: nowrap;
}
</style>
