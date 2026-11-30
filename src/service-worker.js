const BUILD_ID = "__BUILD_ID__";
const PRECACHE_URLS = __PRECACHE_URLS__;
const APP_CACHE_PREFIX = "openskimap-app-";
const APP_CACHE = `${APP_CACHE_PREFIX}${BUILD_ID}`;
const TILE_CACHE = "tiles-cache-v3";
const OBSOLETE_TILE_CACHES = [
  "tiles-cache",
  "tiles-cache-v2",
  "tiles-cache-metadata-v1",
];
// Records the size and age of every response in TILE_CACHE, because Cache
// Storage can't report either without reading each response.
const TILE_INDEX_DB = "tiles-cache-index";
const TILE_INDEX_STORE = "tiles";
const TILE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const TILE_MAX_ENTRIES = 50000;
const TILE_MAX_BYTES = 500 * 1024 * 1024;
const TILE_MAX_QUOTA_FRACTION = 0.25;
// Evict a bit more than necessary, so a full cache doesn't evict on every write.
const TILE_EVICTION_TARGET = 0.9;
const TILE_QUOTA_ERROR_TARGET = 0.75;
const TILE_DELETE_BATCH_SIZE = 100;
const TILE_MAINTENANCE_INTERVAL_MS = 60 * 60 * 1000;
const TILE_NETWORK_TIMEOUT_MS = 3000;
const TILE_ORIGINS = new Set([
  "https://tiles.openskimap.org",
  "https://tiles.openfreemap.org",
  "https://services.arcgisonline.com",
]);

let tileIndexPromise;
// Total { bytes, entries } in the tile index. Undefined when it needs (re)loading.
let tileUsage;
let tileQueue = Promise.resolve();
let lastTileMaintenance;

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(APP_CACHE)
      .then((cache) => cache.addAll(PRECACHE_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((cacheNames) =>
        Promise.all(
          cacheNames
            .filter(
              (cacheName) =>
                (cacheName.startsWith(APP_CACHE_PREFIX) &&
                  cacheName !== APP_CACHE) ||
                cacheName.startsWith("workbox-precache"),
            )
            .map((cacheName) => caches.delete(cacheName)),
        ),
      )
      .then(() => deleteObsoleteTileCaches())
      .catch((error) => console.warn("Unable to delete old caches:", error))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  scheduleTileMaintenance(event);

  const url = new URL(request.url);
  if (TILE_ORIGINS.has(url.origin)) {
    event.respondWith(networkFirstTile(request, event));
    return;
  }

  if (request.mode === "navigate") {
    event.respondWith(networkFirstNavigation(request));
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirst(request));
  }
});

async function cacheFirst(request) {
  const cached = await caches.match(request);
  return cached ?? fetch(request);
}

async function networkFirstNavigation(request) {
  try {
    return await fetch(request);
  } catch {
    return (await caches.match("/")) ?? Response.error();
  }
}

async function networkFirstTile(request, event) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TILE_NETWORK_TIMEOUT_MS);

  try {
    const response = await fetch(request, { signal: controller.signal });
    // Opaque responses are not cached: their size is hidden from us, and
    // browsers can count them as several megabytes each.
    if (response.status === 200) {
      event.waitUntil(storeTile(request.url, response.clone()));
    }
    return response;
  } catch {
    const cached = await getFreshTile(request.url);
    return cached ?? Response.error();
  } finally {
    clearTimeout(timeout);
  }
}

async function getFreshTile(url) {
  try {
    const record = await getTileRecord(url);
    if (!record || isExpired(record)) return undefined;

    // Unlike caches.open(), this doesn't recreate a cleared cache, which would
    // hide from loadTileUsage() that it was cleared.
    return await caches.match(url, { cacheName: TILE_CACHE });
  } catch (error) {
    console.warn("Unable to read cached tile:", error);
    return undefined;
  }
}

async function storeTile(url, response) {
  try {
    // Read the body before queueing, so a slow download doesn't block other
    // writes. Blob size is the decoded size, which is what browsers store.
    const { size } = await response.clone().blob();
    await enqueueTileTask(() => writeTile(url, response, size));
  } catch (error) {
    console.warn("Unable to cache tile:", error);
  }
}

async function writeTile(url, response, size) {
  const maxBytes = await getMaxTileBytes();
  if (size > maxBytes) return;

  try {
    const usage = await loadTileUsage();
    if (usage.bytes + size > maxBytes || usage.entries + 1 > TILE_MAX_ENTRIES) {
      await evictOldestTiles(
        Math.min(maxBytes * TILE_EVICTION_TARGET, maxBytes - size),
        TILE_MAX_ENTRIES * TILE_EVICTION_TARGET,
      );
    }

    // Index before caching (and delete in the opposite order), so that an
    // interruption can't leave behind a tile that cleanup doesn't know about.
    const previous = await getTileRecord(url);
    await updateTileIndex((store) =>
      store.put({ url, size, cachedAt: Date.now() }),
    );
    usage.bytes += size - (previous?.size ?? 0);
    usage.entries += previous ? 0 : 1;

    // Key by URL rather than request, so that a Vary header can't result in
    // several entries for one URL.
    const tileCache = await caches.open(TILE_CACHE);
    await tileCache.put(url, response);
  } catch (error) {
    tileUsage = undefined;
    // The index may now be newer than the cached tile, so drop both.
    await deleteTiles([url]);
    if (!isQuotaError(error)) throw error;

    const usage = await loadTileUsage();
    await evictOldestTiles(
      usage.bytes * TILE_QUOTA_ERROR_TARGET,
      usage.entries * TILE_QUOTA_ERROR_TARGET,
    );
  }
}

// The service worker is regularly stopped when idle, so this runs on the first
// request after each start, and then periodically while it stays alive.
function scheduleTileMaintenance(event) {
  const now = Date.now();
  if (
    lastTileMaintenance !== undefined &&
    now - lastTileMaintenance < TILE_MAINTENANCE_INTERVAL_MS
  ) {
    return;
  }
  lastTileMaintenance = now;

  event.waitUntil(
    enqueueTileTask(maintainTiles).catch((error) =>
      console.warn("Unable to clean up tile cache:", error),
    ),
  );
}

async function maintainTiles() {
  // Retry here in case the worker was stopped during activation.
  await deleteObsoleteTileCaches();
  // Check that the cache and index match before changing either of them.
  await loadTileUsage();
  await deleteExpiredTiles();

  const maxBytes = await getMaxTileBytes();
  const usage = await loadTileUsage();
  if (usage.bytes > maxBytes || usage.entries > TILE_MAX_ENTRIES) {
    await evictOldestTiles(
      maxBytes * TILE_EVICTION_TARGET,
      TILE_MAX_ENTRIES * TILE_EVICTION_TARGET,
    );
  }
}

function deleteObsoleteTileCaches() {
  return Promise.all(OBSOLETE_TILE_CACHES.map((name) => caches.delete(name)));
}

async function deleteExpiredTiles() {
  const expired = IDBKeyRange.upperBound(Date.now() - TILE_MAX_AGE_MS, true);
  let records;
  while ((records = await getOldestTileRecords(expired)).length > 0) {
    await deleteTiles(records.map((record) => record.url));
    tileUsage = undefined;
  }
}

async function evictOldestTiles(targetBytes, targetEntries) {
  const usage = await loadTileUsage();
  while (usage.bytes > targetBytes || usage.entries > targetEntries) {
    const records = await getOldestTileRecords();
    if (records.length === 0) {
      tileUsage = undefined;
      return;
    }

    let { bytes, entries } = usage;
    const urls = [];
    for (const record of records) {
      if (bytes <= targetBytes && entries <= targetEntries) break;
      urls.push(record.url);
      bytes -= record.size;
      entries -= 1;
    }

    await deleteTiles(urls);
    usage.bytes = bytes;
    usage.entries = entries;
  }
}

async function deleteTiles(urls) {
  const tileCache = await caches.open(TILE_CACHE);
  await Promise.all(urls.map((url) => tileCache.delete(url)));
  await updateTileIndex((store) => urls.forEach((url) => store.delete(url)));
}

async function loadTileUsage() {
  if (tileUsage) return tileUsage;

  const records = await readTileIndex((store) => store.getAll());
  const hasCache = await caches.has(TILE_CACHE);
  if (records.length === 0 || !hasCache) {
    // The cache or its index was cleared without the other. Start over, as
    // tiles missing from the index would never be cleaned up.
    await caches.delete(TILE_CACHE);
    await updateTileIndex((store) => store.clear());
    tileUsage = { bytes: 0, entries: 0 };
  } else {
    tileUsage = {
      bytes: records.reduce((total, record) => total + record.size, 0),
      entries: records.length,
    };
  }
  return tileUsage;
}

async function getMaxTileBytes() {
  try {
    const { quota } = await navigator.storage.estimate();
    if (quota > 0) {
      return Math.min(TILE_MAX_BYTES, quota * TILE_MAX_QUOTA_FRACTION);
    }
  } catch {
    // Not supported by this browser.
  }
  return TILE_MAX_BYTES;
}

// Runs cache changes one at a time, to keep the cache, index & usage in sync.
function enqueueTileTask(task) {
  const result = tileQueue.then(task);
  tileQueue = result.catch(() => {});
  return result;
}

function isExpired(record) {
  return Date.now() - record.cachedAt > TILE_MAX_AGE_MS;
}

function getTileRecord(url) {
  return readTileIndex((store) => store.get(url));
}

function getOldestTileRecords(range) {
  return readTileIndex((store) =>
    store.index("cachedAt").getAll(range, TILE_DELETE_BATCH_SIZE),
  );
}

async function readTileIndex(createRequest) {
  const db = await openTileIndex();
  return new Promise((resolve, reject) => {
    const request = createRequest(
      db.transaction(TILE_INDEX_STORE).objectStore(TILE_INDEX_STORE),
    );
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function updateTileIndex(update) {
  const db = await openTileIndex();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(TILE_INDEX_STORE, "readwrite");
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
    update(transaction.objectStore(TILE_INDEX_STORE));
  });
}

function openTileIndex() {
  tileIndexPromise ??= new Promise((resolve, reject) => {
    const request = indexedDB.open(TILE_INDEX_DB, 1);
    request.onupgradeneeded = () => {
      request.result
        .createObjectStore(TILE_INDEX_STORE, { keyPath: "url" })
        .createIndex("cachedAt", "cachedAt");
    };
    request.onsuccess = () => {
      const db = request.result;
      const reset = () => {
        tileIndexPromise = undefined;
        tileUsage = undefined;
      };
      db.onclose = reset;
      db.onversionchange = () => {
        db.close();
        reset();
      };
      resolve(db);
    };
    request.onerror = () => reject(request.error);
  }).catch((error) => {
    tileIndexPromise = undefined;
    throw error;
  });
  return tileIndexPromise;
}

function isQuotaError(error) {
  return error instanceof DOMException && error.name === "QuotaExceededError";
}
