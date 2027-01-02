export interface WeatherHoverStore {
  getSnapshot: () => number | null;
  subscribe: (listener: () => void) => () => void;
  setByte: (byte: number | null) => void;
}

export function normalizeHoverByte(byte: number | null): number | null {
  return byte != null && byte > 0 ? byte : null;
}

export function createWeatherHoverStore(): WeatherHoverStore {
  let hoverByte: number | null = null;
  const listeners = new Set<() => void>();

  return {
    getSnapshot: () => hoverByte,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setByte: (byte: number | null) => {
      const next = normalizeHoverByte(byte);
      if (next === hoverByte) return;
      hoverByte = next;
      for (const listener of listeners) {
        listener();
      }
    },
  };
}
