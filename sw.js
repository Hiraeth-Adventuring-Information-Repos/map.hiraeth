const VERSION = new URL(self.location.href).searchParams.get('v') || '0';
const SHELL_CACHE = `hag-shell-${VERSION}`;
const DATA_CACHE = `hag-data-${VERSION}`;
const ASSET_CACHE = `hag-assets-${VERSION}`;
const NAVIGATION_CACHE = `hag-navigation-${VERSION}`;
const MAX_NAVIGATION_ENTRIES = 32;
const VIEWER_PAGES = [new URL('./', self.location.href), new URL('index.html', self.location.href)];
const TILE_CACHE = 'hag-tiles-v1';
const MAX_TILE_CACHE_ENTRIES = 1024;
const TILE_CACHE_TRIM_INTERVAL = 32;
const ALL_CACHES = [SHELL_CACHE, DATA_CACHE, ASSET_CACHE, NAVIGATION_CACHE, TILE_CACHE];
let tileWritesSinceTrim = 0;

const DEFAULT_VERSIONED_SHELL_ASSETS = [
    'css/leaflet.css',
    'css/style.css',
    'css/stars.css',
    'css/Control.MiniMap.min.css',
    'js/app-config.js',
    'js/shared-utils.js',
    'js/campaign-journeys.js',
    'js/infrastructure.js',
    'js/libs/leaflet.js',
    'js/libs/lucide.min.js',
    'js/libs/purify.min.js',
    'js/app.js',
    'js/starfield.js',
    'js/libs/Control.MiniMap.min.js',
    'maps/atlas-index.json',
    'site.config.json'
];

const DEFAULT_STATIC_SHELL_ASSETS = [
    './',
    'index.html',
    'favicon-16x16.png',
    'favicon-32x32.png',
    'favicon.png',
    'apple-touch-icon.png',
    'images/clouds.webp',
    'images/toggle.svg',
    'css/images/marker-icon.png',
    'css/images/marker-icon-2x.png',
    'css/images/marker-shadow.png',
    'images/poi-icons/settlements.webp',
    'images/poi-icons/structures.webp',
    'images/poi-icons/natural-features.webp',
    'images/poi-icons/other.webp',
    'images/poi-icons/unknown.webp'
];

function versionAsset(asset) {
    if (!asset || asset === './') return asset;
    return asset.includes('?') ? `${asset}&v=${VERSION}` : `${asset}?v=${VERSION}`;
}

function isVersionedTileRequest(url) {
    return url.pathname.includes('/tile/') && url.pathname.endsWith('.webp') && isVersionedShellRequest(url);
}

function isMediaRequest(url) {
    return ['.webp', '.png', '.jpeg', '.jpg', '.svg', '.mp3'].some((extension) => url.pathname.endsWith(extension));
}

async function loadShellAssetConfig() {
    try {
        const configUrl = `site.config.json?v=${VERSION}`;
        const response = await fetch(configUrl, { cache: 'no-store' });
        if (!response.ok) throw new Error(`Config returned ${response.status}`);
        const cacheResponse = response.clone();
        const config = await response.json();
        const serviceWorker = config?.assets?.serviceWorker;
        return {
            versioned: Array.isArray(serviceWorker?.versionedShellAssets)
                ? serviceWorker.versionedShellAssets
                : DEFAULT_VERSIONED_SHELL_ASSETS,
            static: Array.isArray(serviceWorker?.staticShellAssets)
                ? serviceWorker.staticShellAssets
                : DEFAULT_STATIC_SHELL_ASSETS,
            appConfigInShell: serviceWorker?.appConfigInShell === true,
            configAsset: { url: configUrl, response: cacheResponse }
        };
    } catch (error) {
        return {
            versioned: DEFAULT_VERSIONED_SHELL_ASSETS,
            static: DEFAULT_STATIC_SHELL_ASSETS,
            appConfigInShell: false,
            configAsset: null
        };
    }
}

self.addEventListener('install', (event) => {
    event.waitUntil((async () => {
        const configuredAssets = await loadShellAssetConfig();
        const versionedShellAssets = configuredAssets.versioned
            .filter((asset) => !configuredAssets.configAsset || asset !== 'site.config.json')
            .map(versionAsset);
        // The Pages HTML already contains the bootstrap. Keep caching the standalone
        // script for source builds and whenever the config could not be read.
        const appConfigUrl = new URL('js/app-config.js', self.location.href);
        const assetsByCache = new Map();
        for (const asset of [...configuredAssets.static, ...versionedShellAssets]) {
            const url = new URL(asset, self.location.href);
            if (configuredAssets.appConfigInShell &&
                url.origin === appConfigUrl.origin && url.pathname === appConfigUrl.pathname) continue;
            const cacheName = url.pathname.endsWith('.json') ? DATA_CACHE
                : isVersionedTileRequest(url) ? TILE_CACHE
                : isMediaRequest(url) ? ASSET_CACHE
                : SHELL_CACHE;
            if (!assetsByCache.has(cacheName)) assetsByCache.set(cacheName, []);
            assetsByCache.get(cacheName).push(asset);
        }
        await Promise.all([...assetsByCache].map(async ([cacheName, assets]) => {
            const cache = await caches.open(cacheName);
            await cache.addAll(assets);
        }));
        if (configuredAssets.configAsset) {
            const dataCache = await caches.open(DATA_CACHE);
            await dataCache.put(configuredAssets.configAsset.url, configuredAssets.configAsset.response);
        }
        await self.skipWaiting();
    })());
});

self.addEventListener('activate', (event) => {
    event.waitUntil((async () => {
        const keys = await caches.keys();
        await Promise.all(keys.map((key) => {
            if (['hag-shell-', 'hag-data-', 'hag-assets-', 'hag-navigation-'].some(prefix => key.startsWith(prefix)) && !ALL_CACHES.includes(key)) {
                return caches.delete(key);
            }
            return Promise.resolve(false);
        }));
        await trimCache(await caches.open(TILE_CACHE), MAX_TILE_CACHE_ENTRIES);
        await self.clients.claim();
    })());
});

async function networkFirstTask(request, cacheName, fallbackRequest = null) {
    const cache = await caches.open(cacheName);
    try {
        const response = await fetch(request);
        const cacheDone = response && response.ok
            ? cache.put(request, response.clone())
            : Promise.resolve();
        return { response, cacheDone };
    } catch (error) {
        const cached = await cache.match(request);
        if (cached) return { response: cached, cacheDone: Promise.resolve() };
        if (fallbackRequest) {
            const fallback = await cache.match(fallbackRequest);
            if (fallback) return {
                response: fallback,
                cacheDone: Promise.resolve()
            };
        }
        throw error;
    }
}

async function cacheNavigation(request, response) {
    const cache = await caches.open(NAVIGATION_CACHE);
    await cache.put(request, response);
    await trimCache(cache, MAX_NAVIGATION_ENTRIES);
}

async function navigationTask(request, url) {
    // Only the two static viewer pages share content across query strings.
    const viewer = VIEWER_PAGES.find(page => page.pathname === url.pathname);
    let response;
    try {
        response = await fetch(request);
    } catch (error) {
        if (!viewer) {
            const cache = await caches.open(NAVIGATION_CACHE);
            const exact = await cache.match(request);
            if (exact) return { response: exact, cacheDone: Promise.resolve() };
        }
        const shell = await caches.open(SHELL_CACHE);
        // Older workers also stored exact navigation requests in the shell.
        const cached = await shell.match(viewer ? viewer.href : request);
        if (cached) return { response: cached, cacheDone: Promise.resolve() };
        const fallback = await shell.match('index.html');
        if (!fallback) throw error;
        return { response: navigationFallbackResponse(url, fallback), cacheDone: Promise.resolve() };
    }
    // The installed viewer belongs to this release. A navigation (including
    // an empty or redirected response) must never replace it for other URLs.
    const cacheDone = !viewer && response.ok
        ? cacheNavigation(request, response.clone())
        : Promise.resolve();
    return { response, cacheDone };
}

async function fetchAndCacheTask(request, cache) {
    const response = await fetch(request);
    const cacheDone = response && response.ok
        ? cache.put(request, response.clone())
        : Promise.resolve();
    return { response, cacheDone };
}

async function staleWhileRevalidateTask(request, cacheName) {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    if (!cached) return fetchAndCacheTask(request, cache);

    const refreshTask = fetchAndCacheTask(request, cache);
    const cacheDone = refreshTask
        .then((task) => task.cacheDone)
        .catch(() => undefined);
    return { response: cached, cacheDone };
}

async function cacheFirstTask(request, cacheName) {
    const cache = await caches.open(cacheName);
    const cached = await cache.match(request);
    if (cached) return { response: cached, cacheDone: Promise.resolve() };
    const response = await fetch(request);
    const cacheDone = response && response.ok
        ? cache.put(request, response.clone())
        : Promise.resolve();
    return { response, cacheDone };
}

async function trimCache(cache, maxEntries) {
    const requests = await cache.keys();
    const excessCount = Math.max(0, requests.length - maxEntries);
    if (excessCount === 0) return;
    await Promise.all(requests.slice(0, excessCount).map((request) => cache.delete(request)));
}

async function persistentTileCacheTask(request) {
    const cache = await caches.open(TILE_CACHE);
    const cached = await cache.match(request);
    if (cached) {
        return { response: cached, cacheDone: Promise.resolve() };
    }

    const response = await fetch(request);
    let cacheDone = Promise.resolve();
    if (response && response.ok) {
        cacheDone = cache.put(request, response.clone()).then(async () => {
            tileWritesSinceTrim += 1;
            if (tileWritesSinceTrim < TILE_CACHE_TRIM_INTERVAL) return;
            tileWritesSinceTrim = 0;
            await trimCache(cache, MAX_TILE_CACHE_ENTRIES);
        });
    }
    return { response, cacheDone };
}

function respondWithCacheTask(event, task) {
    const taskPromise = Promise.resolve(task);
    event.respondWith(taskPromise.then(({ response }) => response));
    event.waitUntil(taskPromise
        .then(({ cacheDone }) => cacheDone)
        .catch(() => undefined));
}

function isVersionedShellRequest(url) {
    return url.searchParams.has('v');
}

function navigationFallbackResponse(url, shellResponse) {
    const viewer = new URL('./', self.location.href);
    if (!url.pathname.startsWith(viewer.pathname)) return shellResponse;
    const share = /^share\/([A-Za-z0-9_-]+)(?:\/(?:index\.html)?)?$/.exec(url.pathname.slice(viewer.pathname.length));
    if (!share) return shellResponse;

    viewer.hash = share[1];
    // Navigation requests omit fragments. Read the document's URL so a first
    // offline share visit preserves sidebar state as well as query targets.
    const target = JSON.stringify(viewer.pathname + viewer.hash).replace(/</g, '\\u003c');
    return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Open map</title></head>
<body><a id="open-map">Open interactive map</a><script>
const target = new URL(${target}, window.location.href);
target.search = window.location.search;
if (window.location.hash.endsWith('-s=c')) target.hash += '-s=c';
document.getElementById('open-map').href = target.href;
window.location.replace(target.href);
</script></body></html>`, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}

self.addEventListener('fetch', (event) => {
    const { request } = event;
    if (request.method !== 'GET') return;

    const url = new URL(request.url);
    if (url.origin !== self.location.origin) return;

    if (request.mode === 'navigate') {
        respondWithCacheTask(event, navigationTask(request, url));
        return;
    }

    if (url.pathname.endsWith('.json')) {
        // Source pages discover the active asset version through an unversioned
        // config request. Offline, use only this release's installed config.
        const configUrl = new URL('site.config.json', self.location.href);
        const configFallback = url.href === configUrl.href
            ? versionAsset(configUrl.href)
            : null;
        respondWithCacheTask(event, isVersionedShellRequest(url)
            ? cacheFirstTask(request, DATA_CACHE)
            : networkFirstTask(request, DATA_CACHE, configFallback));
        return;
    }

    // Fingerprinted thumbnails share the bounded cross-release tile cache.
    const thumbnail = url.pathname.endsWith('.mini.webp') && /^[a-f0-9]{20}$/.test(url.searchParams.get('v'));
    if (isVersionedTileRequest(url) || thumbnail) {
        respondWithCacheTask(event, persistentTileCacheTask(request));
        return;
    }

    if (isMediaRequest(url)) {
        respondWithCacheTask(event, isVersionedShellRequest(url)
            ? cacheFirstTask(request, ASSET_CACHE)
            : staleWhileRevalidateTask(request, ASSET_CACHE));
        return;
    }

    if (
        url.pathname.endsWith('.css') ||
        url.pathname.endsWith('.js')
    ) {
        respondWithCacheTask(event, isVersionedShellRequest(url)
            ? cacheFirstTask(request, SHELL_CACHE)
            : networkFirstTask(request, SHELL_CACHE));
        return;
    }

    if (
        url.pathname === '/' ||
        url.pathname.endsWith('.html')
    ) {
        respondWithCacheTask(event, staleWhileRevalidateTask(request, SHELL_CACHE));
    }
});
