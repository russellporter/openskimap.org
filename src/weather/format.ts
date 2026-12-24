import {
  type LayerClass,
  type LayerSpec,
  type Manifest,
  valueOf,
} from "./data";

export function getLayerSpec(
  manifest: Manifest,
  layerKey: string,
): LayerSpec | undefined {
  return manifest.layers[layerKey];
}

export function getLayerClasses(
  manifest: Manifest,
  spec: LayerSpec | undefined,
): Record<string, LayerClass> {
  return spec?.classes ?? manifest.classes ?? {};
}

export function isTransparentHex(colour: string): boolean {
  return /^#[0-9a-f]{6}00$/i.test(colour) || colour === "transparent";
}

export function swatchColorForByte(
  manifest: Manifest,
  layerKey: string,
  byte: number | null,
): string | null {
  if (byte == null || byte === 0) return null;
  const spec = getLayerSpec(manifest, layerKey);
  if (!spec) return null;
  if (spec.kind === "classes") {
    const cls = getLayerClasses(manifest, spec)[String(byte)];
    if (!cls || isTransparentHex(cls.colour)) return null;
    return cls.colour;
  }
  if (spec.top && byte === 255) {
    return spec.top.colour;
  }
  return null;
}

export function describeByte(
  manifest: Manifest,
  layerKey: string,
  byte: number | null,
): string {
  const spec = getLayerSpec(manifest, layerKey);
  if (!spec) return "–";
  if (byte == null || byte === 0) {
    return spec.only_snow ? "No snow" : "–";
  }
  if (spec.kind === "classes") {
    const cls = getLayerClasses(manifest, spec)[String(byte)];
    return cls ? cls.name : "–";
  }
  if (spec.top && byte === 255) {
    return spec.top.name;
  }
  const val = valueOf(manifest, layerKey, byte);
  if (!Number.isFinite(val)) return "–";
  const decimals = spec.unit === "°C" ? 1 : 0;
  const formatted = val.toFixed(decimals).replace("-", "−");
  const prefix = byte === 255 && spec.unit !== "°C" ? "≥ " : "";
  const unit = spec.unit ? ` ${spec.unit}` : "";
  return `${prefix}${formatted}${unit}`;
}

export function formatNum(v: number, unit?: string): string {
  const decimals = unit === "°C" && !Number.isInteger(v) ? 1 : 0;
  return v.toFixed(decimals).replace("-", "−");
}

export function rampCss(spec: LayerSpec): string {
  const stops = spec.stops;
  if (!stops || stops.length === 0) {
    return "linear-gradient(to right, #94a3b8, #0b5cd6)";
  }
  const lo = spec.min ?? 0;
  const hi = spec.max ?? stops[stops.length - 1][0];
  const denom = hi - lo || 1;
  return `linear-gradient(to right, ${stops
    .map(([v, c]) => `${c} ${((100 * (v - lo)) / denom).toFixed(1)}%`)
    .join(", ")})`;
}
