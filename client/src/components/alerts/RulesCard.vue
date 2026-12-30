<script setup lang="ts">
import type { AlertRule } from "@satlink/shared";
import { SEVERITY_CHIP } from "../../lib/alerts";
import Card from "../Card.vue";
import ToneChip from "./ToneChip.vue";

defineProps<{ rules: AlertRule[] }>();
</script>

<template>
  <Card class="rules" aria-label="Rules">
    <div>
      <h2>Routing rules</h2>
      <p class="sub">Only the rules in force are listed. Nothing here pages.</p>
    </div>
    <div class="table">
      <div class="row head" aria-hidden="true">
        <span>When</span><span>Goes to</span><span>Behaviour</span>
      </div>
      <div v-for="(r, i) in rules" :key="i" class="row" data-rule>
        <div class="when">
          <ToneChip
            class="sev"
            :tone="SEVERITY_CHIP[r.severity].tone"
            :label="SEVERITY_CHIP[r.severity].label"
          />
          <span>{{ r.when }}</span>
        </div>
        <div class="to">{{ r.goesTo }}</div>
        <div class="how">{{ r.how }}</div>
      </div>
    </div>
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

.table {
  margin: 0 -18px -16px;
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
  border-top: 1px solid var(--border-faint);
  border-bottom: 1px solid var(--border-faint);
  font-size: 11px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.when {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}

.sev {
  margin-top: 1px;
}

.to {
  font-weight: 500;
}

.how {
  color: var(--text-muted);
}

@media (max-width: 1100px) {
  .row {
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
  }

  .row.head {
    display: none;
  }
}
</style>
