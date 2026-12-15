export function cssColor(role: `--osm-${string}`): string {
  return getComputedStyle(document.documentElement)
    .getPropertyValue(role)
    .trim();
}
