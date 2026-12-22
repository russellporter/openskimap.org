import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { createServer } from "vite";

describe("getWebsiteActions", () => {
  let server;
  let getWebsiteActions;

  before(async () => {
    if (!globalThis.location) {
      globalThis.location = {
        hostname: "openskimap.org",
        origin: "https://openskimap.org",
        href: "https://openskimap.org/",
      };
    }
    server = await createServer({
      server: { middlewareMode: true },
      appType: "custom",
      logLevel: "error",
    });
    ({ getWebsiteActions } = await server.ssrLoadModule(
      "/src/components/FeatureActions.tsx",
    ));
  });

  after(async () => {
    await server?.close();
  });

  function renderWebsites(websites) {
    return renderToStaticMarkup(
      React.createElement(React.Fragment, null, getWebsiteActions(websites)),
    );
  }

  it("renders valid http and https URLs with rel=noopener noreferrer", () => {
    const html = renderWebsites([
      "https://example.com",
      "http://example.org/ski",
    ]);
    assert.match(html, /href="https:\/\/example\.com"/);
    assert.match(html, /href="http:\/\/example\.org\/ski"/);
    assert.match(html, /target="_blank"/);
    assert.match(html, /rel="noopener noreferrer"/);
    assert.match(html, /Website \(alternate\)/);
  });

  it("accepts uppercase schemes and trims surrounding whitespace", () => {
    const html = renderWebsites(["  HTTPS://Example.COM/resort  "]);
    assert.match(html, /href="HTTPS:\/\/Example\.COM\/resort"/);
    assert.match(html, /rel="noopener noreferrer"/);
  });

  it("drops non-HTTP schemes, scheme-less strings, and empty strings", () => {
    for (const invalid of [
      "javascript:void(0)",
      "JAVASCRIPT:alert(1)",
      "data:text/plain,marker",
      "tel:+10000000000",
      "ftp://example.com",
      "www.example.com",
      "//example.com",
      "http://",
      "",
      "   ",
    ]) {
      const html = renderWebsites([invalid]);
      assert.equal(html, "", `expected empty markup for ${invalid}`);
      assert.doesNotMatch(html, /<a /);
      assert.doesNotMatch(html, /href=/);
    }
  });

  it("filters invalid entries before slicing to two buttons", () => {
    const html = renderWebsites([
      "javascript:void(0)",
      "https://first.example.com",
      "data:text/plain,marker",
      "http://second.example.com",
      "https://third.example.com",
    ]);
    assert.match(html, /href="https:\/\/first\.example\.com"/);
    assert.match(html, /href="http:\/\/second\.example\.com"/);
    assert.doesNotMatch(html, /third\.example\.com/);
    assert.doesNotMatch(html, /javascript:/);
    assert.doesNotMatch(html, /data:/);
    assert.match(html, /Website \(alternate\)/);
  });
});
