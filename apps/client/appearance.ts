import { colorScheme, setColorScheme, signal, Storage } from "nsh";

type Mode = "system" | "light" | "dark";
export const appearance = signal<Mode>("system");
const key = "collect.appearance";
let revision = 0;

export async function restoreAppearance() {
  const ticket = revision;
  const mode = await Storage.getItem(key).catch(() => null);
  if (ticket !== revision) return;
  const value = mode === "dark" || mode === "light" ? mode : "system";
  setColorScheme(value);
  appearance.set(value);
}

export async function saveAppearance(mode: Mode) {
  revision++;
  await Storage.setItem(key, mode);
  setColorScheme(mode);
  appearance.set(mode);
}

export const foreground = () => colorScheme() === "dark" ? "#e6ede8" : "#202923";
export const accent = () => colorScheme() === "dark" ? "#91ccba" : "#1c6657";
export const muted = () => colorScheme() === "dark" ? "#b0bcb7" : "#596860";
export const paper = () => colorScheme() === "dark" ? "#191d1b" : "#ffffff";
export const sidebar = () => colorScheme() === "dark" ? "#202623" : "#f3f6f3";
export const divider = () => colorScheme() === "dark" ? "#353e38" : "#dfe5e0";
export const selection = () => colorScheme() === "dark" ? "#263e35" : "#dcece3";
export const inputColors = () => ({ color: foreground(), backgroundColor: colorScheme() === "dark" ? "#272d29" : "#ffffff", placeholderColor: colorScheme() === "dark" ? "#bcc7bf" : "#526259" });

export const keyboardFocusRing = (color?: string) => ({
  outlineWidth: 3,
  outlineColor: color ?? (colorScheme() === "dark" ? "#2dd4bf" : "#0b6a61"),
  outlineOffset: -3,
});
