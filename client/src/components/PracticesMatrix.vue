<script setup lang="ts">
import type { PracticesColumn, PracticesRow } from "@satlink/shared";
import { cellState, hasUnreadable } from "../lib/practices";
import type { CellState } from "../lib/state-spec";
import Card from "./Card.vue";
import PracticeMark from "./PracticeMark.vue";

// The repo-by-practice grid. It scrolls inside its own container (the page never scrolls
// sideways) with the repo column pinned. The repo name is a button, so selection works from the
// keyboard; a click anywhere on the row selects too.
defineProps<{
  columns: PracticesColumn[];
  rows: PracticesRow[];
  selected: string | null;
}>();
defineEmits<{ select: [repo: string] }>();

const LEGEND: Array<[CellState, string]> = [
  ["present", "present and valid"],
  ["stale", "present but stale or misconfigured"],
  ["missing", "missing"],
  ["not_applicable", "not applicable"],
  ["unreadable", "could not be read (not a gap)"],
  ["not_defined", "practice not defined yet"],
  ["not_implemented", "no check yet (header says so)"],
  ["not_in_scan", "not in this scan"],
];

function headNote(c: PracticesColumn): string | null {
  if (c.state === "not_defined")
    return `undefined${c.decidedBy === null ? "" : ` (${c.decidedBy})`}`;
  if (c.state === "not_implemented") return "not implemented yet";
  return null;
}
</script>

<template>
  <Card class="matrix" aria-label="Matrix">
    <div class="scroller" tabindex="0" role="region" aria-label="Repos by practice">
      <table>
        <thead>
          <tr>
            <th scope="col" class="repo-col">Repo</th>
            <th v-for="c in columns" :key="c.id" scope="col" :data-state="c.state">
              {{ c.column }}
              <span v-if="headNote(c) !== null" class="head-note">{{ headNote(c) }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="r in rows"
            :key="r.repo"
            :class="{ selected: r.repo === selected }"
            :data-repo="r.repo"
            @click="$emit('select', r.repo)"
          >
            <th scope="row" class="repo-col">
              <button
                type="button"
                class="pick"
                :aria-pressed="r.repo === selected"
                @click.stop="$emit('select', r.repo)"
              >
                <span class="name">{{ r.repo }}</span>
                <span class="kind">{{ r.kind ?? "no longer scanned" }}</span>
                <span
                  v-if="hasUnreadable(r, columns)"
                  class="unread"
                  title="Some practices could not be read: not a gap, not known"
                  ><span aria-hidden="true">? </span>unreadable</span
                >
              </button>
            </th>
            <td v-for="c in columns" :key="c.id">
              <PracticeMark :state="cellState(r, c)" :context="`${r.repo}, ${c.column}`" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <ul class="legend" aria-label="Legend">
      <li v-for="[state, words] in LEGEND" :key="state">
        <PracticeMark :state="state" context="Legend" /><span>{{ words }}</span>
      </li>
    </ul>
  </Card>
</template>

<style scoped>
.matrix {
  padding: 0;
  overflow: hidden;
  gap: 0;
  flex: 999 1 640px;
}

.scroller {
  overflow-x: auto;
}

table {
  border-collapse: separate;
  border-spacing: 0;
  width: 100%;
  min-width: 640px;
}

th,
td {
  padding: 8px 6px;
  border-bottom: 1px solid var(--border-faint);
  text-align: center;
}

thead th {
  background: var(--surface-sunken);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  line-height: 1.25;
  vertical-align: bottom;
  border-bottom-color: var(--border);
}

.repo-col {
  position: sticky;
  left: 0;
  z-index: 1;
  text-align: left;
  min-width: 150px;
  padding-left: 14px;
  background: var(--surface);
}

thead .repo-col {
  background: var(--surface-sunken);
  text-transform: uppercase;
  letter-spacing: 0.05em;
}

.head-note {
  display: block;
  font-weight: 500;
  font-style: italic;
  color: var(--text-faint);
}

tbody tr {
  cursor: pointer;
}

tbody tr:hover > * {
  background: var(--surface-hover);
}

tr.selected > * {
  background: var(--accent-soft);
}

.pick {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 8px;
  width: 100%;
  padding: 4px 0;
  border: 0;
  background: transparent;
  color: var(--text);
  text-align: left;
  cursor: pointer;
  font-size: 14px;
}

.name {
  white-space: nowrap;
  font-weight: 600;
}

.kind {
  font-size: 11px;
  color: var(--text-faint);
}

.unread {
  font-size: 11px;
  font-weight: 600;
  color: var(--chip-neutral-fg);
  border: 1px dashed currentcolor;
  border-radius: var(--radius-chip);
  padding: 0 5px;
  white-space: nowrap;
}

.legend {
  list-style: none;
  margin: 0;
  padding: 12px 18px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px 18px;
  font-size: 12px;
  color: var(--text-muted);
}

.legend li {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.legend :deep(.mark) {
  width: 20px;
  height: 20px;
  font-size: 12px;
}
</style>
