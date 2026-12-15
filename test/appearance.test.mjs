import assert from "node:assert/strict";
import test from "node:test";
import { resolveAppearance } from "../src/components/Appearance.ts";

test("System follows device appearance outside embeds", () => {
  assert.deepEqual(resolveAppearance(null, false, false), {
    preference: "system",
    mode: "light",
  });
  assert.deepEqual(resolveAppearance("system", true, false), {
    preference: "system",
    mode: "dark",
  });
});

test("an invalid stored value is System, including in embeds", () => {
  assert.deepEqual(resolveAppearance("sepia", true, false), {
    preference: "system",
    mode: "dark",
  });
  assert.deepEqual(resolveAppearance("sepia", true, true), {
    preference: "system",
    mode: "light",
  });
});

test("explicit choices override the device and the embed default", () => {
  assert.deepEqual(resolveAppearance("light", true, false), {
    preference: "light",
    mode: "light",
  });
  assert.deepEqual(resolveAppearance("dark", false, true), {
    preference: "dark",
    mode: "dark",
  });
  assert.deepEqual(resolveAppearance(null, true, true), {
    preference: "system",
    mode: "light",
  });
});

async function browserAppearance(testContext, { embedded, storage }) {
  const root = { dataset: {}, style: {} };
  const media = Object.assign(new EventTarget(), { matches: true });
  const window = new EventTarget();
  window.self = window;
  window.top = embedded ? {} : window;
  window.matchMedia = (query) => {
    assert.equal(query, "(prefers-color-scheme: dark)");
    return media;
  };
  Object.defineProperty(window, "localStorage", {
    get() {
      if (!storage) throw new DOMException("Storage disabled", "SecurityError");
      return storage;
    },
  });
  globalThis.window = window;
  globalThis.document = { documentElement: root };
  testContext.after(() => {
    delete globalThis.window;
    delete globalThis.document;
  });

  const appearance = await import(
    `../src/components/Appearance.ts?embedded=${embedded}`
  );
  function assertMode(mode) {
    assert.equal(appearance.getAppearance().mode, mode);
    assert.equal(root.dataset.theme, mode);
    assert.equal(root.style.colorScheme, mode);
  }
  return { ...appearance, assertMode, media, window };
}

test("device and local storage events notify open controls", async (t) => {
  const values = new Map();
  const storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  const browser = await browserAppearance(t, { embedded: false, storage });
  browser.assertMode("dark");
  const changed = t.mock.fn();
  const unsubscribe = browser.subscribeAppearance(changed);
  browser.media.matches = false;
  browser.media.dispatchEvent(new Event("change"));
  browser.assertMode("light");

  browser.setAppearance("dark");
  assert.equal(values.get("appearance"), "dark");
  browser.media.matches = true;
  browser.media.dispatchEvent(new Event("change"));
  browser.assertMode("dark");
  assert.equal(changed.mock.callCount(), 2);

  values.set("appearance", "light");
  const event = Object.assign(new Event("storage"), {
    storageArea: storage,
    key: "appearance",
    newValue: "light",
  });
  browser.window.dispatchEvent(event);
  browser.assertMode("light");
  assert.equal(changed.mock.callCount(), 3);

  // A queued event older than this tab's own choice must not undo it.
  browser.setAppearance("dark");
  browser.assertMode("dark");
  browser.window.dispatchEvent(event);
  browser.assertMode("dark");
  assert.equal(values.get("appearance"), "dark");
  assert.equal(changed.mock.callCount(), 4);

  unsubscribe();
  browser.setAppearance("system");
  browser.assertMode("dark");
  assert.equal(values.has("appearance"), false);
  assert.equal(changed.mock.callCount(), 4);
});

test("an iframe with blocked storage keeps an explicit choice for the tab", async (t) => {
  const browser = await browserAppearance(t, { embedded: true });
  browser.assertMode("light");
  browser.setAppearance("dark");
  browser.assertMode("dark");
  browser.media.matches = false;
  browser.media.dispatchEvent(new Event("change"));
  browser.assertMode("dark");
  browser.setAppearance("system");
  browser.assertMode("light");
});
