<script setup lang="ts">
import type { OverviewPanels } from "@satlink/shared";
import { percentileText, shareLine, unattributedText } from "../lib/evals";
import { formatCount } from "../lib/format";
import ReadingView from "./ReadingView.vue";

// The Overview's Evals panel: the PR reviewer over 7 days, the one harness with a source. The
// design's sparklines and scores belong to harnesses that do not exist, so none is drawn.
defineProps<{ reading: OverviewPanels["evals"] }>();
</script>

<template>
  <ReadingView :reading="reading">
    <template #value="{ value }">
      <div class="evals">
        <p class="what">PR reviewer, last 7 days</p>
        <dl>
          <div class="figure">
            <dt>Pull requests reviewed</dt>
            <dd>{{ formatCount(value.windows["7d"].prs) }}</dd>
          </div>
          <div class="figure">
            <dt>Single clean pass</dt>
            <dd>{{ shareLine(value.windows["7d"].firstPassConverged) }}</dd>
          </div>
          <div class="figure">
            <dt>Turn budget exhausted</dt>
            <dd>{{ shareLine(value.windows["7d"].exhausted) }}</dd>
          </div>
          <div class="figure">
            <dt>Median tokens per PR, attributed rows only</dt>
            <dd>{{ percentileText(value.windows["7d"].tokensPerPr.p50) }}</dd>
          </div>
        </dl>
        <p class="note">{{ unattributedText(value.windows["7d"]) }}</p>
      </div>
    </template>
  </ReadingView>
</template>

<style scoped>
.evals {
  flex: 1 1 100%;
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.what,
.note {
  margin: 0;
  font-size: 12px;
  color: var(--text-muted);
}

dl {
  margin: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.figure {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 2px 10px;
}

dt {
  font-size: 13px;
}

dd {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 13px;
  font-weight: 500;
}
</style>
