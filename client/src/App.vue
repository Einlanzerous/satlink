<script setup lang="ts">
import { ref, watch } from "vue";
import { useRoute } from "vue-router";
import { appTitle } from "./app";
import SideNav from "./components/SideNav.vue";
import ThemeSwitch from "./components/ThemeSwitch.vue";
import { useTheme } from "./theme";

const PHONE = "(max-width: 900px)";

const route = useRoute();
const theme = useTheme();
// A phone starts on the rail so the page content is what you see first.
const collapsed = ref(window.matchMedia(PHONE).matches);

// Picking a destination from the floating phone nav should reveal it.
watch(
  () => route.path,
  () => {
    if (window.matchMedia(PHONE).matches) collapsed.value = true;
  },
);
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
