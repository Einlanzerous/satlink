<script setup lang="ts">
import type { Comparison, Pair, Reading } from "@satlink/shared";
import { formatTime } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";
import StatusChip from "../StatusChip.vue";

// Prod beside dev. `not_comparable` (dev not observed) is drawn by ReadingView as itself: the
// card never fills in a dev column it does not have. A differing row is marked, not just tinted.
defineProps<{ comparison: Reading<Comparison> }>();

const differs = (p: Pair<unknown>): boolean => p.prod !== p.dev;
const text = (v: string | null): string => v ?? "not reported";
</script>

<template>
  <Card title="Prod vs dev" class="comparison">
    <ReadingView :reading="comparison">
      <template #value="{ value }">
        <dl class="grid">
          <dt></dt>
          <dd class="col">Prod</dd>
          <dd class="col">Dev</dd>

          <dt>Health</dt>
          <dd><StatusChip :state="value.health.prod" /></dd>
          <dd><StatusChip :state="value.health.dev" /></dd>

          <dt>Version</dt>
          <dd class="mono">{{ text(value.version.prod) }}</dd>
          <dd class="mono" :class="{ differs: differs(value.version) }">
            {{ text(value.version.dev) }}
            <span v-if="differs(value.version)" class="flag">differs</span>
          </dd>

          <dt>Sha reported</dt>
          <dd class="mono" :title="value.sha.prod ?? undefined">
            {{ value.sha.prod?.slice(0, 7) ?? "not reported" }}
          </dd>
          <dd
            class="mono"
            :class="{ differs: differs(value.sha) }"
            :title="value.sha.dev ?? undefined"
          >
            {{ value.sha.dev?.slice(0, 7) ?? "not reported" }}
            <span v-if="differs(value.sha)" class="flag">differs</span>
          </dd>

          <dt>Image revision</dt>
          <dd class="span pairs">
            <ReadingView :reading="value.imageRevision" compact>
              <template #value="{ value: rev }">
                <span class="mono">{{ rev.prod?.slice(0, 7) ?? "not reported" }}</span>
                <span class="mono" :class="{ differs: differs(rev) }"
                  >{{ rev.dev?.slice(0, 7) ?? "not reported"
                  }}<span v-if="differs(rev)" class="flag">differs</span></span
                >
              </template>
            </ReadingView>
          </dd>

          <dt>Last reported deploy</dt>
          <dd class="span">
            <ReadingView :reading="value.lastReportedDeploy" compact>
              <template #value="{ value: deploy }">
                <span class="mono">{{ formatTime(deploy.reportedAt) }}</span>
              </template>
            </ReadingView>
          </dd>
          <dd v-if="value.lastReportedDeploy.kind === 'value'" class="full muted">
            reported, for the whole service (not split by environment)
          </dd>
        </dl>
      </template>
    </ReadingView>
  </Card>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: minmax(0, 1.1fr) minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
  margin: 0;
  font-size: 13px;
  align-items: center;
}

dt {
  color: var(--text-muted);
}

dd {
  margin: 0;
  min-width: 0;
  overflow-wrap: anywhere;
}

.col {
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.span {
  grid-column: 2 / -1;
}

/* A sentence, not a column's value: it takes the card's width. */
.full {
  grid-column: 1 / -1;
}

.pairs :deep(.reading) {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 8px;
}

.mono {
  font-family: var(--font-mono);
  font-size: 12px;
}

.muted {
  font-size: 12px;
  color: var(--text-muted);
}

.flag {
  display: block;
  white-space: nowrap;
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 400;
}

.differs {
  justify-self: start;
  padding: 2px 6px;
  border-radius: 5px;
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}
</style>
