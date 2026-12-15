// Embedded maps can run where localStorage is disabled.
const tabSettings = new Map<string, string | null>();

export const localSettings = {
  getItem(key: string): string | null {
    if (tabSettings.has(key)) return tabSettings.get(key) ?? null;
    try {
      return window.localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  setItem(key: string, value: string) {
    try {
      window.localStorage.setItem(key, value);
      tabSettings.delete(key);
    } catch {
      tabSettings.set(key, value);
    }
  },
  removeItem(key: string) {
    try {
      window.localStorage.removeItem(key);
      tabSettings.delete(key);
    } catch {
      tabSettings.set(key, null);
    }
  },
};
