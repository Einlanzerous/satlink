<script setup lang="ts">
import { computed } from "vue";
import type { BoxResponse } from "@satlink/shared";
import { formatBytes, formatCount, formatPercent, formatTime } from "../../lib/format";
import Card from "../Card.vue";
import ReadingView from "../ReadingView.vue";

const props = defineProps<{ box: BoxResponse }>();

const uptime = (seconds: number) =>
  seconds >= 86_400
    ? { n: Math.floor(seconds / 86_400), unit: seconds >= 172_800 ? "days" : "day" }
    : { n: Math.floor(seconds / 3600), unit: "h" };

// A group that cannot be read is named beside the hottest figure: it is the hottest of the rest.
const unread = computed(() =>
  [
    ...(props.box.sensors.board.kind === "value" ? [] : ["CPU and board"]),
    ...(props.box.sensors.gpu.kind === "value" ? [] : ["GPU"]),
  ].join(" and "),
);
</script>

<template>
  <div class="tiles">
    <Card class="tile" aria-label="CPU">
      <h2>CPU</h2>
      <div class="figure">
        <ReadingView :reading="box.now.cpuPercent" compact>
          <template #value="{ value }">
            <span class="big">{{ Math.round(value) }}</span>
            <span class="unit">% busy, all CPUs</span>
          </template>
        </ReadingView>
      </div>
      <p class="sub">
        load
        <ReadingView :reading="box.now.load" compact>
          <template #value="{ value }">
            {{ value.load1.toFixed(1) }} · {{ value.load5.toFixed(1) }} ·
            {{ value.load15.toFixed(1) }}
          </template>
        </ReadingView>
      </p>
    </Card>

    <Card class="tile" aria-label="Host memory">
      <h2>Host memory</h2>
      <div class="figure">
        <ReadingView :reading="box.memory" compact>
          <template #value="{ value }">
            <span class="big">{{ formatBytes(value.usedBytes) }}</span>
            <span class="unit">of {{ formatBytes(value.totalBytes) }}</span>
          </template>
        </ReadingView>
      </div>
      <p class="sub">
        <template v-if="box.memory.kind === 'value'">
          {{ formatPercent(box.memory.value.usedBytes / box.memory.value.totalBytes) }} used
        </template>
      </p>
    </Card>

    <Card class="tile" aria-label="GPU memory">
      <h2>GPU memory</h2>
      <div class="figure">
        <ReadingView :reading="box.gpu" compact>
          <template #value="{ value }">
            <span v-for="c in value.cards" :key="c.card" class="gpu-line">
              <span class="big">{{ formatBytes(c.usedBytes) }}</span>
              <span class="unit"
                >of {{ formatBytes(c.totalBytes) }}, {{ formatPercent(c.usedBytes / c.totalBytes)
                }}<template v-if="value.cards.length > 1"> ({{ c.card }})</template></span
              >
            </span>
          </template>
        </ReadingView>
      </div>
      <p class="sub">
        busy
        <ReadingView :reading="box.now.gpuBusyPercent" compact>
          <template #value="{ value }">{{ Math.round(value) }}%</template>
        </ReadingView>
        · power
        <ReadingView :reading="box.now.gpuPowerW" compact>
          <template #value="{ value }">{{ Math.round(value) }} W</template>
        </ReadingView>
        · fan
        <ReadingView :reading="box.now.gpuFanRpm" compact>
          <template #value="{ value }">{{ formatCount(value) }} rpm</template>
        </ReadingView>
      </p>
    </Card>

    <Card class="tile" aria-label="Hottest sensor">
      <h2>Hottest sensor</h2>
      <div class="figure">
        <ReadingView :reading="box.now.hottest" compact>
          <template #value="{ value }">
            <span class="big">{{ Math.round(value.celsius) }}</span>
            <span class="unit">°C, {{ value.label }}</span>
          </template>
        </ReadingView>
      </div>
      <p class="sub">
        <ReadingView :reading="box.now.drive" compact>
          <template #value="{ value }"
            >{{ value.label }} at {{ Math.round(value.celsius) }} °C</template
          >
        </ReadingView>
        <span v-if="unread !== ''" class="unread">{{ unread }} sensors not read</span>
      </p>
    </Card>

    <Card class="tile" aria-label="Uptime">
      <h2>Uptime</h2>
      <div class="figure">
        <ReadingView :reading="box.now.uptime" compact>
          <template #value="{ value }">
            <span class="big">{{ uptime(value.seconds).n }}</span>
            <span class="unit">{{ uptime(value.seconds).unit }}</span>
          </template>
        </ReadingView>
      </div>
      <p class="sub">
        <template v-if="box.now.uptime.kind === 'value'">
          since {{ formatTime(box.now.uptime.value.bootedAt) }}
        </template>
      </p>
    </Card>
  </div>
</template>

<style scoped>
.tiles {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(200px, 100%), 1fr));
  grid-auto-rows: 1fr;
  gap: 20px;
}

h2 {
  margin: 0;
  font-size: 12px;
  font-weight: 600;
  color: var(--text-muted);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.figure {
  min-height: 58px;
}

.big {
  font-family: var(--font-mono);
  font-size: 28px;
  font-weight: 500;
  white-space: nowrap;
}

.unit,
.sub {
  font-size: 12px;
  color: var(--text-muted);
}

/* The unit has a line of its own in every tile, so no tile is a line taller than the next. */
.tile :deep(.reading) {
  flex-direction: column;
  flex-wrap: nowrap;
  align-items: flex-start;
}

.tile .sub :deep(.reading) {
  flex-direction: row;
  flex-wrap: wrap;
  align-items: baseline;
}

.sub {
  margin: 0;
  min-height: 22px;
}

.gpu-line {
  display: flex;
  flex-direction: column;
}

.unread {
  display: block;
  font-weight: 600;
}
</style>
