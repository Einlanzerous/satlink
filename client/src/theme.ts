import { ref, watchEffect } from "vue";

export const THEME_CHOICES = ["system", "light", "dark"] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

const KEY = "satlink-theme";

// Storage can be blocked (privacy modes, embedded frames) and then throws; a
// theme preference is not worth a blank page, so every access falls back.
function stored(): ThemeChoice {
  try {
    const value = localStorage.getItem(KEY);
    return THEME_CHOICES.find((c) => c === value) ?? "system";
  } catch {
    return "system";
  }
}

function persist(choice: ThemeChoice) {
  try {
    if (choice === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, choice);
  } catch {
    // Not persisted; the choice still applies for this page.
  }
}

// "system" removes the attribute so the prefers-color-scheme rule decides.
export function useTheme() {
  const theme = ref<ThemeChoice>(stored());
  watchEffect(() => {
    persist(theme.value);
    const root = document.documentElement;
    if (theme.value === "system") {
      root.removeAttribute("data-theme");
    } else {
      root.dataset.theme = theme.value;
    }
  });
  return theme;
}
