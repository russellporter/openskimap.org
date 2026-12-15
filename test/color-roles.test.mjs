import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { themes } from "../src/components/Theme.ts";

const src = fileURLToPath(new URL("../src/", import.meta.url));

const dataColorFiles = new Set([
  "components/Checkbox.tsx", // Map legend activity colors
  "components/EmbedCode.tsx", // Fixed code sample palette
  "components/Legend.tsx",
  "components/Map.tsx",
  "components/SlopeTerrainRenderer.ts",
  "components/StateReducer.ts", // Hand-drawn track color
  "components/TerrainPalette.ts", // Terrain basemap paint
  "components/TrackDrawingManager.ts",
  "utils/TrackParser.ts",
  "weather/WeatherMap.ts",
]);

const exceptions = {
  "index.css": [
    "color: #3cb6e3;", // Satellite toggle's distinct blue
    "background-image: linear-gradient(to right, #2a9fa3, #1a5fa0);", // Wordmark gradient
    "border: 2px solid #000;", // Height-profile map marker ring
    "box-shadow: 0 0 0 1px rgba(255, 255, 255, 0.5);", // Map marker halo
  ],
  "components/HeightProfile.tsx": ['el.style.border = "2px solid #000";'], // Map marker ring
  "components/Theme.ts": [
    // MUI needs concrete colors for palette calculations. Checked against CSS below.
    'background: { paper: "#152235", default: "#0f1928" },',
    'text: { primary: "#f2f6ff", secondary: "#b1c1d7" },',
    'divider: "#35455a",',
    'primary: { main: "#86b4ff" },',
  ],
  "weather/WeatherInspector.css": [
    // Selection and station map markers, including their outlines and shadows
    "border: 3px solid #fff;",
    "background: #16202a;",
    "0 0 0 2px #16202a,",
    "0 2px 8px rgba(0, 0, 0, 0.42);",
    "background: #0b5cd6;",
    "0 0 0 2px #0b5cd6,",
    "0 2px 8px rgba(11, 92, 214, 0.48);",
  ],
  "weather/WeatherPanel.css": [
    "background: linear-gradient(135deg, var(--osm-accent), #2196f3);", // Snowcast icon gradient
    "background: repeating-linear-gradient(115deg, #f59e0b 0 5px, #fcd34d 5px 9px);", // Forecast stripe contrast
  ],
  "weather/WeatherPanel.tsx": [
    'return "linear-gradient(to right, #94a3b8, #0b5cd6)";', // Weather value scale fallback
    'if (cs.length === 0) return "#cbd5e1";', // Empty weather class scale
    String.raw`.filter((c) => !/^#fff(fff)?$/i.test(c) && !/^#[0-9a-f]{6}00$/i.test(c))`, // Input pattern
  ],
};

const indexCss = readFileSync(join(src, "index.css"), "utf8");
const lightRoot = indexCss.match(/^:root\s*\{[^}]*\}/)?.[0] ?? "";
const darkRoot =
  indexCss.match(/^:root\[data-theme="dark"\]\s*\{[^}]*\}/m)?.[0] ?? "";
const definitions = /(--osm-[\w-]+)\s*:\s*([^;]+);/g;
function readRoles(root) {
  return Object.fromEntries(
    Array.from(root.matchAll(definitions), ([, role, value]) => [
      role,
      value.trim(),
    ]),
  );
}

const roles = new Set(Object.keys(readRoles(lightRoot)));
const darkRoles = readRoles(darkRoot);
const references = /(?:\bvar\(\s*|\bcssColor\(\s*["'])(--osm-[\w-]+)/g;
const namedColors =
  "white|black|gr[ae]y|silver|red|maroon|orange|yellow|olive|lime|green|aqua|cyan|teal|blue|navy|fuchsia|magenta|purple|pink|brown|gold|crimson|tomato|coral|salmon|indigo|violet";
const literals = new RegExp(
  [
    String.raw`#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{3,4})(?![\w-])`,
    String.raw`\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(\s*(?:[-+.\d]|none\b|from\b|srgb\b|display-p3\b)[^()]*\)`,
    // A named color after a colon, a quote or a space, on a line that sets a color property
    String.raw`(?<=(?:color|background|border|outline|fill|stroke|shadow|gradient)[^;\n]*[\s:"'(,])(?:${namedColors})(?![\w-])`,
  ].join("|"),
  "gi",
);

test("light and dark define the same interface color roles", () => {
  assert.ok(roles.size > 0);
  assert.deepEqual(Object.keys(darkRoles).sort(), Array.from(roles).sort());
});

test("the dark MUI palette matches the dark CSS roles", () => {
  const { background, text, divider, primary } = themes.dark.palette;
  assert.deepEqual(
    [
      background.paper,
      background.default,
      text.primary,
      text.secondary,
      divider,
      primary.main,
    ],
    ["surface", "subtle", "ink", "muted", "line", "accent"].map(
      (role) => darkRoles[`--osm-${role}`],
    ),
  );
});

test("interface color literals and color role references", () => {
  const errors = [];
  for (const file of readdirSync(src, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (!file.isFile()) continue;
    const path = join(file.parentPath, file.name).slice(src.length);
    const source = readFileSync(join(src, path), "utf8");
    for (const [, role] of source.matchAll(references)) {
      if (!roles.has(role)) errors.push(`${path}: undefined role ${role}`);
    }
    if (!/\.(?:css|tsx?)$/.test(path) || dataColorFiles.has(path)) continue;

    const allowed = [...(exceptions[path] ?? [])];
    const checked = (
      path === "index.css"
        ? source
            .replace(lightRoot, lightRoot.replace(definitions, ""))
            .replace(darkRoot, darkRoot.replace(definitions, ""))
        : source
    ).replace(/^.+$/gm, (line) => {
      const index = allowed.indexOf(line.trim());
      if (index < 0) return line;
      allowed.splice(index, 1);
      return "";
    });
    for (const [literal] of checked.matchAll(literals)) {
      errors.push(`${path}: use a color role for ${literal}`);
    }
  }
  assert.deepEqual(errors, []);
});
