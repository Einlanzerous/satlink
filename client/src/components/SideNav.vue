<script setup lang="ts">
import { useRoute } from "vue-router";
import { NAV_ITEMS } from "../nav";
import type { ThemeChoice } from "../theme";
import ThemeSwitch from "./ThemeSwitch.vue";

const collapsed = defineModel<boolean>("collapsed", { required: true });
const theme = defineModel<ThemeChoice>("theme", { required: true });
defineProps<{ title: string; version: string | null }>();

// The drill-down is its own route, and the design marks it under Services.
const route = useRoute();
</script>

<template>
  <nav id="primary-nav" class="sidenav" :class="{ collapsed }" aria-label="Primary">
    <div class="brand">
      <div class="mark">
        <svg aria-hidden="true" width="28" height="28" viewBox="0 0 64 64" fill="currentColor">
          <path
            d="M13.44 32.66 L19.38 27.68 L28.89 39.01 L22.95 43.99ZM5.78 39.09 L11.72 34.1 L21.23 45.43 L15.29 50.42ZM32.11 16.99 L38.05 12.01 L47.56 23.34 L41.62 28.32ZM39.77 10.57 L45.71 5.58 L55.22 16.91 L49.28 21.9ZM22.84 32.43 L36.19 21.23 L38.16 23.57 L24.81 34.77Z"
          />
          <path d="M20.11 24.74 L29.09 17.2 L40.89 31.26 L31.91 38.8Z" />
          <path
            d="M44.96 37.27A7.65 7.65 0 0 1 37.12 43.85L37.22 40.79A4.59 4.59 0 0 0 41.93 36.84Z"
          />
          <path
            d="M51.02 38.12A13.77 13.77 0 0 1 36.9 49.97L37.01 46.91A10.71 10.71 0 0 0 47.99 37.69Z"
          />
          <circle cx="30.5" cy="28" r="3.57" fill="var(--brand-mark-dot)" />
        </svg>
      </div>
      <div class="lbl brand-name">{{ title }}</div>
    </div>
    <ul class="items">
      <li v-for="item in NAV_ITEMS" :key="item.name">
        <RouterLink
          :to="item.path"
          class="item"
          :class="{ section: item.name === 'services' && route.name === 'service' }"
          :title="collapsed ? item.label : undefined"
        >
          <svg
            aria-hidden="true"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.5"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path :d="item.icon" />
          </svg>
          <span class="lbl">{{ item.label }}</span>
        </RouterLink>
      </li>
    </ul>
    <div class="foot">
      <div class="version lbl">
        {{ version === null ? "Version unknown" : `Version ${version}` }}
      </div>
      <div class="controls">
        <ThemeSwitch v-model="theme" />
        <button
          type="button"
          class="toggle"
          :aria-expanded="!collapsed"
          aria-controls="primary-nav"
          :aria-label="collapsed ? 'Expand navigation' : 'Collapse navigation'"
          :title="collapsed ? 'Expand navigation' : 'Collapse navigation'"
          :data-direction="collapsed ? 'right' : 'left'"
          @click="collapsed = !collapsed"
        >
          <svg
            aria-hidden="true"
            width="18"
            height="18"
            viewBox="0 0 16 16"
            fill="none"
            stroke="currentColor"
            stroke-width="1.6"
            stroke-linecap="round"
            stroke-linejoin="round"
          >
            <path :d="collapsed ? 'M6 3l5 5-5 5' : 'M10 3L5 8l5 5'" />
          </svg>
        </button>
      </div>
    </div>
  </nav>
</template>

<style scoped>
.sidenav {
  flex: 0 0 200px;
  width: 200px;
  /* Pinned to the viewport so the bottom controls stay in reach on a long page. */
  position: sticky;
  top: 0;
  align-self: flex-start;
  height: 100dvh;
  overflow-y: auto;
  padding: 20px 14px;
  background: var(--surface);
  border-right: 1px solid var(--border);
  display: flex;
  flex-direction: column;
  gap: 22px;
}

.foot {
  margin-top: auto;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.version {
  font-size: 11px;
  color: var(--text-nav);
  opacity: 0.8;
  padding: 0 4px;
  font-variant-numeric: tabular-nums;
}

.controls {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.collapsed .foot {
  align-items: center;
}

/* Collapsed rail: the toggle drops below the theme icons, which stack so all of them stay usable
   in 64px. */
.collapsed .controls,
.collapsed .controls :deep(.switch) {
  flex-direction: column;
}

.collapsed .controls {
  gap: 12px;
}

.toggle {
  flex: none;
  width: 36px;
  height: 36px;
  border-radius: var(--radius-item);
  border: 1px solid var(--border);
  background: var(--surface);
  color: var(--text-nav);
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
}

.toggle:hover {
  background: var(--surface-hover);
}

.brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 8px;
}

.mark {
  flex: 0 0 28px;
  width: 28px;
  height: 28px;
  border-radius: 8px;
  background: var(--brand-mark-bg);
  color: var(--brand-mark-fg);
  display: flex;
  align-items: center;
  justify-content: center;
}

.brand-name {
  font-weight: 700;
  font-size: 18px;
  letter-spacing: -0.01em;
}

.items {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.item {
  display: flex;
  align-items: center;
  gap: 10px;
  min-height: 40px;
  padding: 9px 10px;
  border-radius: var(--radius-item);
  font-size: 14px;
  font-weight: 500;
  color: var(--text-nav);
  text-decoration: none;
}

.item:hover {
  background: var(--surface-hover);
  text-decoration: none;
}

.item.router-link-exact-active,
.item.section {
  background: var(--accent-soft);
  color: var(--accent);
  font-weight: 600;
}

/* Collapsed keeps the labels in the accessibility tree: an icon-only link
   still needs its name. */
.collapsed {
  flex-basis: 64px;
  width: 64px;
  padding: 20px 8px;
  align-items: center;
}

.collapsed .lbl {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
}

.collapsed .item {
  width: 44px;
  justify-content: center;
  padding-inline: 0;
}

/* On a phone the nav is a 64px rail and expanding it floats over the page
   instead of pushing the content off-screen. */
@media (max-width: 900px) {
  .sidenav {
    position: fixed;
    inset: 0 auto 0 0;
    height: 100dvh;
    z-index: 20;
  }

  .sidenav:not(.collapsed) {
    box-shadow: var(--shadow-overlay);
  }
}
</style>
