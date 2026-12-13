<script setup lang="ts">
import { computed, ref } from "vue";
import type { HarnessCard, PrReviewerCard } from "@satlink/shared";
import { getEvals } from "../api/client";
import AccessDenied from "../components/AccessDenied.vue";
import Card from "../components/Card.vue";
import ConnectionNote from "../components/ConnectionNote.vue";
import ReadingView from "../components/ReadingView.vue";
import ReloadButton from "../components/ReloadButton.vue";
import PrReviewerFigures from "../components/evals/PrReviewerFigures.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { EVALS_POLL_MS, HARNESS_WHAT, harnessText } from "../lib/evals";

const key = ref("evals");
const polled = usePolled(getEvals, key, EVALS_POLL_MS);
const { data, notice, updatedAt, checkedAt, refresh } = polled;

const { renderFailed, failure } = useBoardFeedback(polled, key);
const noted = computed(
  () => notice.value === "signin" || (data.value !== null && !renderFailed.value),
);

const reviewer = computed<PrReviewerCard | null>(() => data.value?.cards[0] ?? null);
const harnesses = computed<HarnessCard[]>(() =>
  data.value === null ? [] : (data.value.cards.slice(1) as HarnessCard[]),
);
</script>

<template>
  <div class="board">
    <p class="lede">
      Every harness that grades the AI side of the SDLC, plus Eidolon. A harness with no source
      shows no number.
    </p>

    <div class="live" role="status">
      <ConnectionNote
        v-if="noted && failure !== null"
        class="pinned"
        :words="failure"
        :since="data !== null && !renderFailed ? updatedAt : null"
        :now="checkedAt"
      />
    </div>

    <AccessDenied v-if="notice === 'refused'" @retry="refresh" />
    <template v-else-if="data === null && notice === 'signin'" />
    <Card v-else-if="data === null && notice === 'none'" class="state" aria-busy="true">
      <p>Loading the evals…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No evals to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
      <ReloadButton />
    </Card>
    <template v-else>
      <Card v-if="reviewer !== null" class="reviewer" :data-card="reviewer.id">
        <div>
          <h2>{{ reviewer.title }}</h2>
          <p class="what">
            Passes and tokens per pull request, from the reviewer's own runs. This is not a catch
            rate: seeded-bug scoring is not wired (SATL-38).
          </p>
        </div>
        <ReadingView :reading="reviewer.reading">
          <template #value="{ value }">
            <PrReviewerFigures :value="value" />
          </template>
        </ReadingView>
      </Card>

      <div class="harnesses">
        <Card v-for="card in harnesses" :key="card.id" class="harness" :data-card="card.id">
          <div class="head">
            <h2>{{ card.title }}</h2>
            <span class="chip">{{ harnessText(card.reading).label }}</span>
          </div>
          <p class="what">{{ HARNESS_WHAT[card.id] }}</p>
          <p class="detail">{{ harnessText(card.reading).detail }}</p>
        </Card>
      </div>
    </template>
  </div>
</template>

<style scoped>
.board {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}

.live {
  display: contents;
}

.lede,
.state p,
.what,
.detail {
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
  line-height: 1.4;
}

h2 {
  margin: 0;
  font-size: 15px;
  font-weight: 650;
}

.reviewer .what {
  margin-top: 2px;
}

.harnesses {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
}

@media (max-width: 1100px) {
  .harnesses {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 700px) {
  .harnesses {
    grid-template-columns: minmax(0, 1fr);
  }
}

.harness {
  border-style: dashed;
  border-color: var(--border-strong);
}

.head {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  gap: 8px;
}

.chip {
  flex: 0 0 auto;
  font-size: 12px;
  font-weight: 600;
  padding: 1px 7px;
  border-radius: var(--radius-chip);
  background: var(--chip-neutral-bg);
  color: var(--chip-neutral-fg);
  outline: 1px dashed currentcolor;
  outline-offset: -2px;
  white-space: nowrap;
}
</style>
