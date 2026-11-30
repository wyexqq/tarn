import { createSignal } from "solid-js";

export type Theme = "light" | "dark";
export type ThemeChoice = "system" | "light" | "dark";

const media = window.matchMedia("(prefers-color-scheme: dark)");
const [systemDark, setSystemDark] = createSignal(media.matches);
const [choice, setChoice] = createSignal<ThemeChoice>("system");

media.addEventListener("change", (event) => setSystemDark(event.matches));

export function themeChoice(): ThemeChoice {
  return choice();
}

export function setThemeChoice(value: ThemeChoice): void {
  setChoice(value);
}

export function effectiveTheme(): Theme {
  const picked = choice();
  if (picked === "light" || picked === "dark") {
    return picked;
  }
  return systemDark() ? "dark" : "light";
}
