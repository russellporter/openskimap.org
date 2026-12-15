import { useSyncExternalStore } from "react";
import { localSettings } from "../utils/localSettings.ts";

export type Appearance = "system" | "light" | "dark";
type Mode = Exclude<Appearance, "system">;

export function resolveAppearance(
  value: string | null,
  deviceIsDark: boolean,
  embedded: boolean,
): { preference: Appearance; mode: Mode } {
  if (value === "light" || value === "dark") {
    return { preference: value, mode: value };
  }
  return {
    preference: "system",
    mode: deviceIsDark && !embedded ? "dark" : "light",
  };
}

const key = "appearance";
const media =
  typeof window === "undefined"
    ? undefined
    : window.matchMedia("(prefers-color-scheme: dark)");
const embedded = typeof window !== "undefined" && window.self !== window.top;
const listeners = new Set<() => void>();
let snapshot = resolveAppearance(
  media ? localSettings.getItem(key) : null,
  media?.matches ?? false,
  embedded,
);

function applyMode() {
  const root = document.documentElement;
  root.dataset.theme = snapshot.mode;
  root.style.colorScheme = snapshot.mode;
}

function update(value: string | null) {
  const next = resolveAppearance(value, media?.matches ?? false, embedded);
  if (snapshot.mode === next.mode && snapshot.preference === next.preference) {
    return;
  }
  snapshot = next;
  applyMode();
  listeners.forEach((listener) => listener());
}

if (media) {
  applyMode();
  media.addEventListener("change", () => update(snapshot.preference));
  window.addEventListener("storage", (event) => {
    if (event.key !== key && event.key !== null) return;
    try {
      if (event.storageArea !== window.localStorage) return;
    } catch {
      return;
    }
    // Read the stored value, not the event's: a queued event can be older
    // than a choice made in this tab.
    update(localSettings.getItem(key));
  });
}

export function setAppearance(preference: Appearance) {
  const value = preference === "system" ? null : preference;
  if (value === null) {
    localSettings.removeItem(key);
  } else {
    localSettings.setItem(key, value);
  }
  update(value);
}

// Each React root reads the same snapshot.
export const getAppearance = () => snapshot;
export function subscribeAppearance(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const useAppearance = () =>
  useSyncExternalStore(subscribeAppearance, getAppearance);
