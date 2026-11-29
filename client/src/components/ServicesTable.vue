<script setup lang="ts">
import { computed } from "vue";
import type { EnvBlock, OverviewEnv, ServiceRow } from "@satlink/shared";
import { scaleLatency } from "../lib/format";
import Card from "./Card.vue";
import DayCells from "./DayCells.vue";
import ReadingView from "./ReadingView.vue";
import ServiceStatus from "./ServiceStatus.vue";

const props = withDefaults(
  defineProps<{ services: ServiceRow[]; env: OverviewEnv; title?: string }>(),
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

// The coverage text is the API's, printed once in full; the p95 column header carries the short form.
const coverage = computed(() => lines.value[0]?.block.coverage ?? null);

// The window p95 is the worst of, as the readings report it; nothing is claimed with no value.
const p95Window = computed(() => {
  const minutes = lines.value.flatMap(({ block: { p95 } }) =>
    p95.kind === "value" ? [p95.value.windowMinutes] : [],
  );
  return minutes.length === 0 ? null : [...new Set(minutes)].join(" or ");
});

// not_comparable means dev is simply not observed for this service: the absence of a chip says so,
// where a label on every such row would be noise. Any other reason is a real fault and is drawn.
function showDevChip(block: EnvBlock, row: ServiceRow): boolean {
  return (
    block.env === "prod" &&
    !(row.devChip.kind === "unavailable" && row.devChip.reason === "not_comparable")
  );
}

// The chip names dev itself; a gap or a stale "in sync" draws no chip, so it needs the word.
function devNeedsName({ devChip }: ServiceRow): boolean {
  return devChip.kind !== "value" || (devChip.stale && devChip.value.releasesAhead === 0);
}
</script>

<template>
  <Card class="services">
    <header class="head">
      <h2>{{ title }}</h2>
      <p class="legend">
        Bars: last 24 h, one cell per hour. Shorter: a failed probe (shortest: unhealthy). Dashed:
        an hour with no probe, never a good one. Blue chip: dev is ahead.
      </p>
    </header>
    <p v-if="lines.length === 0" class="empty">No services are registered yet.</p>
    <div v-else class="wrap">
      <p class="narrow-note">p95: Traefik-routed only.</p>
      <!-- Explicit roles: the narrow layout changes `display`, which drops table semantics. -->
      <table role="table">
        <colgroup>
          <col />
          <col />
          <col class="col-p95" />
          <col class="col-day" />
        </colgroup>
        <thead role="rowgroup">
          <tr role="row">
            <th role="columnheader">Service</th>
            <th role="columnheader">{{ env === "prod" ? "Prod version" : "Version" }}</th>
            <th role="columnheader" :title="coverage ?? undefined">
              p95 <span class="cov">Traefik-routed only</span>
            </th>
            <th role="columnheader">24 h</th>
          </tr>
        </thead>
        <tbody role="rowgroup">
          <tr v-for="{ key, row, block } in lines" :key="key" role="row">
            <th scope="row" role="rowheader" class="service">
              <ServiceStatus :reading="block.status">
                <RouterLink :to="{ name: 'service', params: { name: row.name } }" class="link">{{
                  row.name
                }}</RouterLink>
                <span v-if="env === 'both'" class="env-tag">{{ block.env }}</span>
              </ServiceStatus>
            </th>
            <td role="cell" class="version">
              <div class="version-line">
                <ReadingView :reading="block.identity" compact>
                  <template #value="{ value }">
                    <span
                      v-if="value.version !== null"
                      class="mono"
                      :title="value.sha ?? undefined"
                      >{{ value.version }}</span
                    >
                    <span v-else class="muted" :title="value.sha ?? undefined"
                      >no version reported</span
                    >
                  </template>
                </ReadingView>
                <span v-if="showDevChip(block, row)" class="dev">
                  <span v-if="devNeedsName(row)" class="muted">dev</span>
                  <ReadingView :reading="row.devChip" compact>
                    <template #value="{ value }">
                      <span v-if="value.releasesAhead > 0" class="ahead"
                        >dev {{ value.devVersion ?? "ahead"
                        }}<span v-if="value.devVersion !== null" class="sr-only"> is ahead</span>
                      </span>
                    </template>
                  </ReadingView>
                </span>
              </div>
            </td>
            <td role="cell" class="p95">
              <span class="narrow-label" aria-hidden="true">p95</span>
              <ReadingView :reading="block.p95" compact>
                <template #value="{ value }">
                  <span class="mono latency" :title="`Worst of last ${value.windowMinutes} min`"
                    >{{ scaleLatency(value.ms).value }} {{ scaleLatency(value.ms).unit }}</span
                  >
                </template>
              </ReadingView>
            </td>
            <td role="cell" class="day"><DayCells :cells="block.series24h" /></td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-if="coverage !== null" class="footnote">
      p95<template v-if="p95Window !== null">: worst of the last {{ p95Window }} min</template>.
      {{ coverage }}
    </p>
    <slot name="footer" />
  </Card>
</template>

<style scoped>
.services {
  flex: 999 1 640px;
  padding-inline: 0;
  overflow: hidden;
}

.services > :not(.wrap) {
  margin-inline: 18px;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 16px;
}

h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.legend,
.footnote,
.empty,
.narrow-note {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

.legend {
  flex: 0 1 52ch;
}

.empty {
  padding: 12px 0;
}

/* The layout follows the card's width, not the window's: the card is narrower beside the box. */
.wrap {
  container-type: inline-size;
}

table {
  width: 100%;
  table-layout: fixed;
  border-collapse: collapse;
}

/* Wide enough for "stale, as of 14:03" on one line. */
.col-p95 {
  width: 128px;
}

/* 24 cells of 5 px with 2 px gaps are 166 px, plus this column's padding. */
.col-day {
  width: 190px;
}

th,
td {
  height: 44px;
  padding: 8px 6px;
  text-align: left;
  vertical-align: middle;
  border-bottom: 1px solid var(--border-faint);
  overflow-wrap: anywhere;
}

th:first-child {
  padding-left: 18px;
}

th:last-child,
td:last-child {
  padding-right: 18px;
}

thead th {
  height: auto;
  background: var(--surface-sunken);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
  border-block: 1px solid var(--border-faint);
}

.cov {
  display: block;
  font-weight: 400;
  letter-spacing: 0;
  text-transform: none;
}

.service {
  font-size: 14px;
  font-weight: 600;
}

.link {
  color: var(--text);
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

.version-line,
.dev {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 2px 8px;
  min-width: 0;
}

.dev {
  gap: 2px 4px;
}

/* A column is narrow: a "stale, as of" mark wraps inside it instead of crossing into the next. */
td :deep(.stale-mark),
.service :deep(.stale-mark) {
  white-space: normal;
}

.mono {
  font-family: var(--font-mono);
  font-size: 13px;
}

.latency {
  color: var(--text-muted);
}

.muted {
  font-size: 12px;
  color: var(--text-muted);
}

.ahead {
  font-size: 10px;
  font-weight: 700;
  padding: 1px 6px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent);
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.narrow-note,
.narrow-label {
  display: none;
}

/* Too narrow for four columns (a phone): each service is a block, nothing scrolls or hides. */
@container (max-width: 559px) {
  .narrow-note {
    display: block;
    padding: 0 18px 8px;
  }

  .narrow-label {
    display: inline;
    margin-right: 6px;
    font-size: 11px;
    color: var(--text-muted);
  }

  table,
  tbody {
    display: block;
  }

  /* Off screen, still read as the column headers. */
  thead {
    position: absolute;
    width: 1px;
    height: 1px;
    overflow: hidden;
    clip-path: inset(50%);
  }

  tbody tr {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    padding: 10px 18px;
    border-top: 1px solid var(--border-faint);
  }

  tbody th,
  tbody td {
    display: block;
    height: auto;
    padding: 0;
    border: 0;
  }

  tbody th:first-child,
  tbody td:last-child {
    padding: 0;
  }

  .service,
  .day {
    flex: 0 0 100%;
  }

  /* p95 sits at the end of the version's line, or takes its own when both do not fit. */
  .version {
    flex: 1 0 auto;
    max-width: 100%;
  }

  .p95 {
    margin-left: auto;
  }

  /* Under the name, past the mark. */
  tbody td.version,
  tbody td.day {
    padding-left: 26px;
  }
}
</style>
