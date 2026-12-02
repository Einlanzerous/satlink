<script setup lang="ts">
import { computed, nextTick, onUnmounted, ref, useId, watch } from "vue";

// A note behind an "i". A hovering mouse, keyboard focus or a tap shows it; Escape, a second
// activation, leaving it or a press elsewhere hides it. The text stays in the DOM while hidden, so
// the button's description is there for a screen reader without opening anything.
// The `trigger` slot replaces the "i" with content that already says something where the tip sits (an
// Unprobed chip), so the tip adds no icon; the whole slot is then the button, and its text is its name.
// The note is placed against the nearest positioned ancestor, not the button: give it one that
// fits the window, and the note takes its width from it and cannot leave it sideways.
defineProps<{ label?: string }>();
defineSlots<{ default(): unknown; trigger?(): unknown }>();

const id = useId();
const root = ref<HTMLElement | null>(null);
const note = ref<HTMLElement | null>(null);

// Three independent reasons to be open: losing one must not close a note another still holds.
const hovered = ref(false);
const focused = ref(false);
const pinned = ref(false);
const open = computed(() => hovered.value || focused.value || pinned.value);
const above = ref(false);

function close() {
  hovered.value = false;
  focused.value = false;
  pinned.value = false;
}

// A finger "enters" on every tap; counting it as hover would fight the tap's own toggle.
function hover(event: PointerEvent, inside: boolean) {
  if (event.pointerType !== "touch") hovered.value = inside;
}

function toggle() {
  if (pinned.value) close();
  else pinned.value = true;
}

// The note itself can take focus (a tap or a text selection on it), which is not leaving.
function onFocusOut(event: FocusEvent) {
  if (root.value?.contains(event.relatedTarget as Node | null)) return;
  focused.value = false;
  pinned.value = false;
}

// On the document: a hovering mouse has no focus here, and not every browser focuses a tapped button.
function onKeydown(event: KeyboardEvent) {
  if (event.key === "Escape" && !event.isComposing) close();
}
function onPointerDown(event: PointerEvent) {
  if (!root.value?.contains(event.target as Node)) close();
}

function listen(on: boolean) {
  const method = on ? "addEventListener" : "removeEventListener";
  document[method]("keydown", onKeydown as EventListener);
  document[method]("pointerdown", onPointerDown as EventListener);
}

watch(open, async (now) => {
  listen(now);
  above.value = false;
  if (!now) return;
  await nextTick();
  const box = note.value?.getBoundingClientRect();
  const anchor = root.value?.getBoundingClientRect();
  if (box === undefined || anchor === undefined) return;
  // Below unless that runs off the window and there is room over the button.
  above.value = box.bottom > window.innerHeight && anchor.top >= box.height + 8;
});
onUnmounted(() => listen(false));
</script>

<template>
  <span
    ref="root"
    class="infotip"
    @pointerenter="hover($event, true)"
    @pointerleave="hover($event, false)"
    @focusout="onFocusOut"
  >
    <button
      type="button"
      class="trigger"
      :class="{ wrapping: $slots.trigger !== undefined }"
      :aria-label="label"
      :aria-describedby="id"
      @focus="focused = true"
      @click="toggle"
    >
      <slot v-if="$slots.trigger" name="trigger" />
      <svg
        v-else
        aria-hidden="true"
        width="16"
        height="16"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
      >
        <circle cx="8" cy="8" r="6.25" />
        <path d="M8 7.25v3.5M8 5h.01" />
      </svg>
    </button>
    <span
      v-show="open"
      :id="id"
      ref="note"
      role="tooltip"
      tabindex="-1"
      class="note"
      :class="{ above }"
    >
      <slot />
    </span>
  </span>
</template>

<style scoped>
.infotip {
  display: inline-flex;
}

/* A 36 px target that does not make the line it sits on any taller. */
.trigger {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  margin-block: -8px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-item);
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

/* Wrapping content (a chip's glyph and text): the button is the whole of it, so the target, the
   hover and the focus ring are the content's own size and shape. */
.trigger.wrapping {
  display: inline-flex;
  align-items: center;
  width: auto;
  height: auto;
  margin: 0;
  border-radius: inherit;
  color: inherit;
  font: inherit;
  cursor: help;
}

.trigger.wrapping:hover {
  background: transparent;
  color: inherit;
}

.trigger:hover {
  background: var(--surface-hover);
  color: var(--text);
}

.note {
  position: absolute;
  z-index: 5;
  top: calc(100% + 12px);
  left: -10px;
  width: max-content;
  max-width: min(52ch, 100% + 20px);
  padding: 10px 14px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-control);
  background: var(--surface);
  box-shadow: 0 8px 24px rgb(0 0 0 / 0.18);
  color: var(--text);
  font-size: 13px;
  font-weight: 400;
  line-height: 1.5;
}

.note.above {
  top: auto;
  bottom: calc(100% + 12px);
}

/* Covers the gap to the button, so a mouse can travel into the note without losing it. */
.note::before {
  content: "";
  position: absolute;
  inset-inline: 0;
  bottom: 100%;
  height: 13px;
}

.note.above::before {
  top: 100%;
  bottom: auto;
}
</style>
