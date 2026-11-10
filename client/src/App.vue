<script setup lang="ts">
import { onMounted, onUnmounted, ref, watch } from "vue";
import { useRoute } from "vue-router";
import { appTitle } from "./app";
import SideNav from "./components/SideNav.vue";
import ThemeSwitch from "./components/ThemeSwitch.vue";
import { useTheme } from "./theme";

const PHONE = "(max-width: 900px)";

const route = useRoute();
const theme = useTheme();
const phone = window.matchMedia(PHONE);
// A phone starts on the rail so the page content is what you see first.
const collapsed = ref(phone.matches);

// Picking a destination from the floating phone nav should reveal it.
watch(
  () => route.path,
  () => {
    if (phone.matches) collapsed.value = true;
  },
);

// Shrinking into phone width (rotation, window resize) must not leave the
// overlay open over the content.
function onViewportChange(event: MediaQueryListEvent) {
  if (event.matches) collapsed.value = true;
}

// Escape closes the floating phone nav; on a wide screen nothing floats.
function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && phone.matches) collapsed.value = true;
}

onMounted(() => {
  phone.addEventListener("change", onViewportChange);
  document.addEventListener("keydown", onKeydown);
});
onUnmounted(() => {
  phone.removeEventListener("change", onViewportChange);
  document.removeEventListener("keydown", onKeydown);
});
</script>

<template>
  <div class="shell">
    <SideNav v-model:collapsed="collapsed" :title="appTitle" />
    <main>
      <header>
        <h1>{{ route.meta.title }}</h1>
        <ThemeSwitch v-model="theme" />
      </header>
      <RouterView />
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
