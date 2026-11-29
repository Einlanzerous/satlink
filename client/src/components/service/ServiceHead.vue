<script setup lang="ts">
import { computed } from "vue";
import type { Comparison, OverviewEnv, Reading, ServiceEnvBlock } from "@satlink/shared";
import { formatDuration } from "../../lib/format";
import { RESTARTS_SCOPE_TEXT, statusDotTone } from "../../lib/service";
import EnvToggle from "../EnvToggle.vue";
import ReadingView from "../ReadingView.vue";
import StatusChip from "../StatusChip.vue";

// The page's one heading: breadcrumb, the name with its state dot and chips, and the container's
// own facts. `name` is null until the server has named the service, and `prod` and `comparison` are
// null whenever no reading may be drawn (Dev, 403, loading, a failure with no data).
const props = defineProps<{
  name: string | null;
  prod: ServiceEnvBlock | null;
  comparison: Reading<Comparison> | null;
  /** The readings are the last good ones after a failed refresh. */
  outdated: boolean;
}>();
const env = defineModel<OverviewEnv>("env", { required: true });

const dot = computed(() => (props.prod === null ? null : statusDotTone(props.prod.status)));
</script>

<template>
  <header class="head">
    <div class="who">
      <nav class="crumbs" aria-label="Breadcrumb">
        <RouterLink to="/">Overview</RouterLink>
        <span aria-hidden="true">/</span>
        <RouterLink to="/services">Services</RouterLink>
        <template v-if="name !== null">
          <span aria-hidden="true">/</span>
          <span aria-current="page">{{ name }}</span>
        </template>
      </nav>

      <div class="title" :class="{ outdated }">
        <span v-if="dot !== null" class="dot" :data-tone="dot" aria-hidden="true"></span>
        <h1>{{ name ?? "Service" }}</h1>
        <template v-if="prod !== null">
          <span class="labelled">
            <span v-if="prod.status.kind !== 'value'" class="lab">prod status</span>
            <ReadingView :reading="prod.status" compact>
              <template #value="{ value }">
                <StatusChip :state="value.state" />
              </template>
            </ReadingView>
          </span>
          <span class="labelled">
            <span v-if="prod.identity.kind !== 'value'" class="lab">prod version</span>
            <ReadingView :reading="prod.identity" compact>
              <template #value="{ value }">
                <span class="version">
                  prod {{ value.version ?? "no version reported" }}
                  <span v-if="value.sha !== null" class="sha" :title="value.sha">{{
                    value.sha.slice(0, 7)
                  }}</span>
                </span>
              </template>
            </ReadingView>
          </span>
          <!-- Only a comparison both sides were observed for names dev (SATL-115). -->
          <ReadingView v-if="comparison?.kind === 'value'" :reading="comparison" compact>
            <template #value="{ value }">
              <span class="version dev">dev {{ value.version.dev ?? "no version reported" }}</span>
            </template>
          </ReadingView>
        </template>
      </div>

      <dl v-if="prod !== null" class="facts" :class="{ outdated }">
        <div data-fact="uptime">
          <dt>Uptime</dt>
          <dd>
            <ReadingView :reading="prod.uptime">
              <template #value="{ value }">
                <span class="figure">{{ formatDuration(value.seconds) }}</span>
                since the container started
              </template>
            </ReadingView>
          </dd>
        </div>
        <div data-fact="restarts">
          <dt>Restarts</dt>
          <dd>
            <ReadingView :reading="prod.restarts">
              <template #value="{ value }">
                <span class="figure">{{ value.count }}</span>
                {{ RESTARTS_SCOPE_TEXT[value.scope] }}
              </template>
            </ReadingView>
          </dd>
        </div>
      </dl>
    </div>

    <EnvToggle v-model="env" />
  </header>
</template>

<style scoped>
.head {
  display: flex;
  flex-wrap: wrap;
  gap: 14px;
  align-items: flex-start;
  justify-content: space-between;
}

.who {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.crumbs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 8px;
  font-size: 13px;
  color: var(--text-muted);
  overflow-wrap: anywhere;
}

.title {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px 12px;
}

h1 {
  margin: 0;
  min-width: 0;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.02em;
  overflow-wrap: anywhere;
}

/* The dot repeats the status chip beside it, so it is hidden from assistive tech. */
.dot {
  width: 12px;
  height: 12px;
  margin: 0 4px;
  border-radius: 50%;
}

.dot[data-tone="ok"] {
  background: var(--state-ok);
  box-shadow: 0 0 0 4px var(--chip-ok-bg);
}

.dot[data-tone="warn"] {
  background: var(--state-warn);
  box-shadow: 0 0 0 4px var(--chip-warn-bg);
}

.dot[data-tone="bad"] {
  background: var(--state-bad);
  box-shadow: 0 0 0 4px var(--chip-bad-bg);
}

.dot[data-tone="neutral"] {
  border: 2px dotted var(--chip-neutral-fg);
}

/* Not `.chip`: a parent's scoped rule reaches StatusChip's root and would repaint its tone. */
.version {
  padding: 3px 9px;
  border-radius: var(--radius-chip);
  background: var(--track);
  font-family: var(--font-mono);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.version.dev {
  background: var(--accent-soft);
  color: var(--accent);
}

/* A label never wraps away from the reading it names. */
.labelled {
  display: inline-flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 8px;
  min-width: 0;
}

.lab {
  font-size: 12px;
  color: var(--text-muted);
}

.sha {
  color: var(--text-muted);
}

.facts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 20px;
  margin: 0;
  font-size: 13px;
  color: var(--text-muted);
}

.facts div {
  display: flex;
  align-items: baseline;
  gap: 6px;
  min-width: 0;
}

dt {
  font-weight: 600;
}

dd {
  margin: 0;
  min-width: 0;
}

.figure {
  font-family: var(--font-mono);
  color: var(--text);
}

.outdated {
  outline: 2px dashed var(--chip-warn-fg);
  outline-offset: 4px;
  border-radius: var(--radius-chip);
}
</style>
