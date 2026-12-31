<script setup lang="ts">
import { ref, useId } from "vue";
import type { AlertRule } from "@satlink/shared";
import { SEVERITY_CHIP } from "../../lib/alerts";
import Card from "../Card.vue";
import ToneChip from "./ToneChip.vue";

// Rules change rarely, so the side bar says only when each one applies; where it goes and how it
// behaves are in the dialog.
defineProps<{ rules: AlertRule[] }>();

const dialog = ref<HTMLDialogElement | null>(null);
const titleId = useId();

// The dialog has no padding of its own, so a click whose target is the dialog is on the backdrop.
// A drag that starts on the text and is released over the backdrop also clicks the dialog, so the
// press has to have started there too.
let pressedOnBackdrop = false;

function onDialogPointerDown(event: PointerEvent) {
  pressedOnBackdrop = event.target === dialog.value;
}

function onDialogClick(event: MouseEvent) {
  if (event.target === dialog.value && pressedOnBackdrop) dialog.value?.close();
  pressedOnBackdrop = false;
}
</script>

<template>
  <Card class="rules" aria-label="Rules">
    <div class="top">
      <h2>Routing rules</h2>
      <button type="button" class="button" aria-haspopup="dialog" @click="dialog?.showModal()">
        View details
      </button>
    </div>
    <ul class="list">
      <li v-for="(r, i) in rules" :key="i" class="when" data-rule>
        <ToneChip
          class="sev"
          column="severity"
          :tone="SEVERITY_CHIP[r.severity].tone"
          :label="SEVERITY_CHIP[r.severity].label"
        />
        <span>{{ r.when }}</span>
      </li>
    </ul>

    <dialog
      ref="dialog"
      class="dialog"
      :aria-labelledby="titleId"
      @pointerdown="onDialogPointerDown"
      @click="onDialogClick"
    >
      <div class="body">
        <div class="top bar">
          <div>
            <h2 :id="titleId">Routing rules</h2>
            <p class="sub">Only the rules in force are listed. Nothing here pages.</p>
          </div>
          <button type="button" class="button" @click="dialog?.close()">Close</button>
        </div>
        <!-- Sighted column headings on a wide window. Each cell carries its own label (hidden here,
             shown when the rows stack), so a screen reader and a narrow window both have them. -->
        <div class="row head" aria-hidden="true">
          <span>When</span><span>Goes to</span><span>Behaviour</span>
        </div>
        <div v-for="(r, i) in rules" :key="i" class="row" data-rule-detail>
          <div class="when">
            <ToneChip
              class="sev"
              column="severity"
              :tone="SEVERITY_CHIP[r.severity].tone"
              :label="SEVERITY_CHIP[r.severity].label"
            />
            <span><span class="label">When: </span>{{ r.when }}</span>
          </div>
          <div class="to"><span class="label">Goes to: </span>{{ r.goesTo }}</div>
          <div class="how"><span class="label">Behaviour: </span>{{ r.how }}</div>
        </div>
      </div>
    </dialog>
  </Card>
</template>

<style scoped>
h2 {
  margin: 0;
  font-size: 16px;
  font-weight: 650;
}

.sub {
  margin: 2px 0 0;
  font-size: 12px;
  color: var(--text-muted);
}

.top {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
}

.button {
  flex: none;
  min-height: 36px;
  padding: 0 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--text);
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.button:hover {
  background: var(--surface-hover);
}

.list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
  font-size: 13px;
  line-height: 1.4;
}

.list li + li {
  padding-top: 12px;
  border-top: 1px solid var(--border-faint);
}

.when {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.sev {
  margin-top: 1px;
}

.dialog {
  width: min(880px, 100vw - 32px);
  max-width: none;
  max-height: calc(100dvh - 32px);
  padding: 0;
  overflow: auto;
  overscroll-behavior: contain;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-card);
  background: var(--surface);
  color: var(--text);
}

.dialog::backdrop {
  background: rgb(0 0 0 / 0.45);
}

.bar {
  align-items: flex-start;
  padding: 16px 18px;
}

.row {
  display: grid;
  grid-template-columns: 1.3fr 1.5fr 1.4fr;
  gap: 12px;
  align-items: start;
  padding: 12px 18px;
  border-top: 1px solid var(--border-faint);
  font-size: 13px;
  line-height: 1.4;
}

.row.head {
  align-items: center;
  padding: 8px 18px;
  background: var(--surface-sunken);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

/* Read aloud always; drawn only where the column headings are gone. */
.label {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}

.to {
  font-weight: 500;
}

.how {
  color: var(--text-muted);
}

@media (max-width: 760px) {
  .row {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .row.head {
    display: none;
  }

  .label {
    position: static;
    width: auto;
    height: auto;
    clip-path: none;
    display: block;
    font-size: 11px;
    font-weight: 600;
    color: var(--text-muted);
    letter-spacing: 0.05em;
    text-transform: uppercase;
  }
}
</style>
