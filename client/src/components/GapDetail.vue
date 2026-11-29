<script setup lang="ts">
import { computed, ref, watch } from "vue";
import type { PracticesColumn, PracticesRow } from "@satlink/shared";
import { coverageText, detailCells, gapColumns, rowCoverage } from "../lib/practices";
import Card from "./Card.vue";
import StatusChip from "./StatusChip.vue";

// The selected row: every defined practice that is not present, with the scan's own bounded
// evidence and the registry's fix. An unreadable cell is listed as unknown with no fix: the scan
// does not know it is a gap, so the panel does not say so.
const props = defineProps<{ row: PracticesRow | null; columns: PracticesColumn[] }>();

const cells = computed(() => (props.row === null ? [] : detailCells(props.row, props.columns)));
const coverage = computed(() =>
  props.row === null ? null : rowCoverage(props.row, props.columns),
);
const gaps = computed(() => (props.row === null ? 0 : gapColumns(props.row, props.columns).length));

const copied = ref<{ path: string; ok: boolean } | null>(null);
watch(
  () => props.row?.repo,
  () => (copied.value = null),
);
async function copy(path: string) {
  try {
    await navigator.clipboard.writeText(path);
    copied.value = { path, ok: true };
  } catch {
    copied.value = { path, ok: false };
  }
}
</script>

<template>
  <Card class="detail" :title="row?.repo" aria-label="Gap detail">
    <!-- Always in the DOM so a change is announced: selecting a row says what the panel now shows. -->
    <p class="sr-only" role="status">
      {{
        row === null
          ? ""
          : `Selected ${row.repo}: ${coverage === null ? "" : coverageText(coverage)}`
      }}
    </p>
    <p v-if="row === null" class="muted">Select a repo to see its gaps and how to fix each one.</p>
    <template v-else>
      <p v-if="coverage !== null" class="count">{{ coverageText(coverage) }}</p>
      <p class="muted">
        <template v-if="cells.length === 0">Nothing to fix here.</template>
        <template v-else
          >{{ gaps }} known {{ gaps === 1 ? "gap" : "gaps"
          }}<template v-if="cells.length > gaps"
            >, {{ cells.length - gaps }} not known (unreadable or not in this scan)</template
          >.</template
        >
      </p>
      <article v-for="c in cells" :key="c.column.id" class="gap" :data-state="c.state">
        <div class="head">
          <h3>{{ c.column.column }}</h3>
          <StatusChip :state="c.state" />
        </div>
        <p v-if="c.evidence !== ''" class="evidence">{{ c.evidence }}</p>
        <template v-if="(c.state === 'missing' || c.state === 'stale') && c.column.fix !== null">
          <p class="wording">{{ c.column.fix.wording }}</p>
          <div class="path">
            <code>{{ c.column.fix.path }}</code>
            <button
              type="button"
              class="copy"
              :aria-label="`Copy path ${c.column.fix.path}`"
              @click="copy(c.column.fix.path)"
            >
              {{
                copied?.path === c.column.fix.path ? (copied.ok ? "Copied" : "Copy failed") : "Copy"
              }}
            </button>
          </div>
        </template>
      </article>
    </template>
  </Card>
</template>

<style scoped>
.copy {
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

.detail {
  flex: 1 1 320px;
}

p {
  margin: 0;
}

.sr-only {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.muted {
  font-size: 13px;
  color: var(--text-muted);
}

.count {
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
}

.gap {
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
}

h3 {
  margin: 0;
  font-size: 14px;
  font-weight: 600;
}

.evidence,
.wording {
  font-size: 13px;
  line-height: 1.45;
  overflow-wrap: anywhere;
}

.evidence {
  color: var(--text-muted);
}

.path {
  display: flex;
  align-items: center;
  gap: 8px;
  background: var(--surface-subtle);
  border-radius: 8px;
  padding: 6px 6px 6px 10px;
}

@media (max-width: 520px) {
  .path {
    flex-direction: column;
    align-items: flex-start;
  }
}

code {
  flex: 1;
  min-width: 0;
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}
</style>
