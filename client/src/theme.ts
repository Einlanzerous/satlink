import { ref, watchEffect } from "vue";

export const THEME_CHOICES = ["system", "light", "dark"] as const;
export type ThemeChoice = (typeof THEME_CHOICES)[number];

const KEY = "satlink-theme";

function stored(): ThemeChoice {
  const value = localStorage.getItem(KEY);
  return THEME_CHOICES.find((c) => c === value) ?? "system";
}

// "system" removes the attribute so the prefers-color-scheme rule decides.
export function useTheme() {
  const theme = ref<ThemeChoice>(stored());
  watchEffect(() => {
    const root = document.documentElement;
    if (theme.value === "system") {
      root.removeAttribute("data-theme");
      localStorage.removeItem(KEY);
    } else {
      root.dataset.theme = theme.value;
      localStorage.setItem(KEY, theme.value);
    }
  });
  return theme;
}
