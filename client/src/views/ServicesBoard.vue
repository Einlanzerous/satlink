<script setup lang="ts">
import { computed, ref } from "vue";
import { useRouter } from "vue-router";
import { getOverview } from "../api/client";
import AccessDenied from "../components/AccessDenied.vue";
import Card from "../components/Card.vue";
import ServicesTable from "../components/ServicesTable.vue";
import { useBoardFeedback } from "../composables/useBoardFeedback";
import { usePolled } from "../composables/usePolled";
import { formatClock } from "../lib/format";

// The launching point to a service: the Overview's table, all of it, with a search. Prod only,
// like the Overview (see DevNotice).
const source = ref("prod");
const { data, error, loading, updatedAt, refresh } = usePolled(() => getOverview("prod"), source);
const { renderFailed, failure, recovered } = useBoardFeedback(data, error, source);

const query = ref("");
const needle = computed(() => query.value.trim().toLowerCase());
const matches = computed(() =>
  (data.value?.services ?? []).filter((s) => s.name.toLowerCase().includes(needle.value)),
);

// Enter opens the service the search has settled on: an exact name, or the only match.
const router = useRouter();
function open(event: KeyboardEvent) {
  if (event.isComposing || needle.value === "") return;
  const exact = matches.value.find((s) => s.name.toLowerCase() === needle.value);
  const target = exact ?? (matches.value.length === 1 ? matches.value[0] : undefined);
  if (target !== undefined) void router.push({ name: "service", params: { name: target.name } });
}
</script>

<template>
  <div class="board">
    <div class="live" role="status">
      <p v-if="data !== null && failure !== null" class="stale-note">
        {{ failure }} Showing the last good data from
        {{ updatedAt !== null ? formatClock(updatedAt) : "earlier" }}: it may be out of date.
      </p>
      <p v-else-if="recovered" class="recovered">Updates have resumed; the data is current.</p>
    </div>

    <AccessDenied v-if="error === 'unauthorized'" @retry="refresh" />
    <Card v-else-if="loading && data === null" class="state" aria-busy="true">
      <p>Loading the services…</p>
    </Card>
    <Card v-else-if="data === null || renderFailed" class="state" title="No services to show">
      <p role="alert">{{ failure }} Nothing is shown rather than a guess. Retrying every 30 s.</p>
    </Card>
    <template v-else>
      <div class="search">
        <input
          v-model="query"
          type="search"
          aria-label="Search services"
          placeholder="Search services"
          autocomplete="off"
          spellcheck="false"
          @keydown.enter="open"
        />
        <span class="count" role="status"
          >{{ matches.length }} of {{ data.services.length }} services</span
        >
      </div>
      <div class="data" :class="{ outdated: failure !== null }">
        <Card v-if="matches.length === 0 && data.services.length > 0" class="state">
          <p>No service matches “{{ query.trim() }}”.</p>
        </Card>
        <!-- The wrapper keeps the card's row-layout flex-basis from becoming a height here. -->
        <div v-else>
          <ServicesTable
            title="All services"
            detailed
            :services="matches"
            :env="data.env"
            :generated-at="data.generatedAt"
          />
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.board,
.data {
  display: flex;
  flex-direction: column;
  gap: 20px;
  min-width: 0;
}

.state p {
  margin: 0;
  color: var(--text-muted);
}

.live {
  display: contents;
}

.recovered {
  margin: 0;
  padding: 10px 14px;
  border-radius: var(--radius-control);
  background: var(--chip-ok-bg);
  color: var(--chip-ok-fg);
  font-weight: 600;
  font-size: 13px;
}

.search {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px 14px;
}

input {
  flex: 0 1 360px;
  min-width: 0;
  min-height: 40px;
  padding: 0 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 14px;
}

.count {
  font-size: 13px;
  color: var(--text-muted);
}

/* Last good data after a failed refresh: flagged by the note above and a dashed edge. */
.outdated {
  outline: 2px dashed var(--chip-warn-fg);
  outline-offset: 6px;
  border-radius: var(--radius-card);
}
</style>
