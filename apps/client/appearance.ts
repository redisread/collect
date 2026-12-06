import { colorScheme, platform, setColorScheme, signal, Storage } from "nsh";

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

export const foreground = () => colorScheme() === "dark" ? "#e8e7e3" : "#282823";
export const accent = () => colorScheme() === "dark" ? "#b5cec1" : "#365c4c";
export const muted = () => colorScheme() === "dark" ? "#b4b3ab" : "#62635c";
export const paper = () => colorScheme() === "dark" ? (platform.os === "ios" ? "#000000" : "#121311") : "#fdfcf9";
export const sidebar = () => colorScheme() === "dark" ? "#1b1d19" : "#f2f1eb";
export const divider = () => colorScheme() === "dark" ? "#343630" : "#deded5";
export const selection = () => colorScheme() === "dark" ? "#2a3430" : "#e2e9e1";
export const inputColors = () => ({
  color: foreground(), placeholderColor: muted(), backgroundColor: sidebar(),
  borderWidth: 1, borderColor: colorScheme() === "dark" ? "#777b71" : "#81857b", borderRadius: 6,
});

export const keyboardFocusRing = (color?: string) => ({
  outlineWidth: 3,
  outlineColor: color ?? accent(),
  outlineOffset: -3,
});
