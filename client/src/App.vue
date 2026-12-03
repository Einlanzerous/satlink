<script setup lang="ts">
import { computed, nextTick, onMounted, onUnmounted, provide, ref, watch } from "vue";
import { useRoute, useRouter } from "vue-router";
import { getVersion } from "./api/client";
import { appTitle } from "./app";
import ConnectionNote from "./components/ConnectionNote.vue";
import SideNav from "./components/SideNav.vue";
import { HEADER_SLOT } from "./header-slot";
import { ERROR_TEXT } from "./lib/api-errors";
import { blockedNavigation, heldNavigation } from "./router";
import { useTheme } from "./theme";

const PHONE = "(max-width: 900px)";

const route = useRoute();
const router = useRouter();
const held = heldNavigation(router);
const blocked = blockedNavigation(router);
const heldWords = computed(() => {
  if (blocked?.value != null) {
    return "The page you chose could not be loaded: some of its files did not arrive, even after the page was loaded afresh once. Reload the page to try again.";
  }
  const error = held?.value;
  if (error !== "network" && error !== "server") return null;
  return `${ERROR_TEXT[error]} The page you chose opens when the server answers. Retrying every 30 s.`;
});
const theme = useTheme();
const phone = window.matchMedia(PHONE);
const isPhone = ref(phone.matches);
// A phone starts on the rail so the page content is what you see first.
const collapsed = ref(phone.matches);
// null until the read answers and after a failed one: the nav says "unknown", never a guess.
const version = ref<string | null>(null);
// While it is unknown it is read again when the connection or the tab comes back.
let readingVersion = false;
async function readVersion() {
  if (readingVersion || version.value !== null) return;
  readingVersion = true;
  const r = await getVersion();
  readingVersion = false;
  version.value = r.ok ? r.data : null;
}
function readVersionOnReturn() {
  if (!document.hidden) void readVersion();
}
// Expanded on a phone the nav floats over the page: the page behind is inert and a scrim catches taps.
const overlayOpen = computed(() => isPhone.value && !collapsed.value);

// Boards teleport their scope and refresh controls into the header through this element.
const headerSlot = ref<HTMLElement | null>(null);
provide(HEADER_SLOT, headerSlot);

// Picking a destination from the floating phone nav should reveal it.
watch(
  () => route.path,
  () => {
    if (isPhone.value) collapsed.value = true;
  },
);

// Closing by scrim tap leaves focus on <body>; put it back on the nav toggle like Escape does.
watch(overlayOpen, async (open) => {
  if (open) return;
  await nextTick();
  if (document.activeElement === document.body) {
    document.querySelector<HTMLElement>("#primary-nav .toggle")?.focus();
  }
});

// Shrinking into phone width (rotation, window resize) must not leave the
// overlay open over the content.
function onViewportChange(event: MediaQueryListEvent) {
  isPhone.value = event.matches;
  if (event.matches) collapsed.value = true;
}

// Escape closes the floating phone nav; on a wide screen nothing floats.
function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && isPhone.value) collapsed.value = true;
}

onMounted(() => {
  void readVersion();
  window.addEventListener("online", readVersion);
  document.addEventListener("visibilitychange", readVersionOnReturn);
  phone.addEventListener("change", onViewportChange);
  document.addEventListener("keydown", onKeydown);
});
onUnmounted(() => {
  window.removeEventListener("online", readVersion);
  document.removeEventListener("visibilitychange", readVersionOnReturn);
  phone.removeEventListener("change", onViewportChange);
  document.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="shell">
    <SideNav
      v-model:collapsed="collapsed"
      v-model:theme="theme"
      :title="appTitle"
      :version="version"
    />
    <div
      v-if="overlayOpen"
      class="scrim"
      data-testid="scrim"
      aria-hidden="true"
      @click="collapsed = true"
    ></div>
    <main :inert="overlayOpen">
      <!-- Hidden, not removed: other boards teleport into the slot as they mount. A board with
           `ownHeading` draws the page's one h1 itself. -->
      <header v-show="!route.meta.ownHeading">
        <h1 v-if="!route.meta.ownHeading">{{ route.meta.title }}</h1>
        <div ref="headerSlot" class="header-slot"></div>
      </header>
      <RouterView />
      <!-- At the bottom: a board's own note is pinned to the top. -->
      <div class="held" role="status">
        <ConnectionNote
          v-if="heldWords !== null"
          class="held-note"
          :words="heldWords"
          :reload-to="blocked ?? undefined"
        />
      </div>
    </main>
  </div>
</template>

<style scoped>
.shell {
  position: relative;
  min-height: 100vh;
  display: flex;
  align-items: stretch;
}

.scrim {
  position: fixed;
  inset: 0;
  z-index: 10;
  background: rgb(0 0 0 / 0.4);
}

main {
  flex: 1 1 0;
  min-width: 0;
  padding: 24px 28px 40px;
  display: flex;
  flex-direction: column;
  gap: 20px;
}

header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.held {
  display: contents;
}

/* Reached from the pinned menu, so it must be in view wherever the board is scrolled. */
.held-note {
  position: sticky;
  bottom: 12px;
  z-index: 7;
}

.header-slot {
  display: flex;
  min-width: 0;
}

h1 {
  margin: 0;
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

@media (max-width: 900px) {
  main {
    margin-left: 64px;
    padding: 16px 14px 32px;
  }
}
</style>
