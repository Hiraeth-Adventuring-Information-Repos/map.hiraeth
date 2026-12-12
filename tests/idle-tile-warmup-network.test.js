const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync('js/app.js', 'utf8');
const warmupSource = source.slice(source.indexOf('function isIdleTileWarmupAllowed('),
    source.indexOf('// ⚡ Bolt:', source.indexOf('function scheduleIdleTileWarmup(')));

function createWarmup({ mobile = false, count = 8, performance = {}, onIdle, onFetch } = {}) {
    const requests = [];
    const layers = [];
    let idleSlices = 0;
    const mapInfo = { width: 8192, height: 6144 };
    const tileSource = { urlTemplate: 'tile/map/{z}/{x}/{y}.webp', tileSize: 256, maxZoom: 5,
        leafletNativeZoom: 0, zoomOffset: 5, cacheVersion: 'native' };
    const candidates = Array.from({ length: count }, (_, index) => ({ url: `tile/map/5/${index}/0.webp?v=native` }));
    const context = {
        idleTileWarmupTimer: null, idleTileWarmupGeneration: 1, idleDetailTileLayer: null,
        idleTileWarmupController: null, AbortController,
        currentMapData: mapInfo, currentImageLayer: {}, currentMapBaseLayerMode: 'tile',
        isMobileLayoutActive: mobile,
        document: { hidden: false }, navigator: { connection: { effectiveType: '4g', saveData: false } },
        mapOptions: { minZoom: -5, maxZoom: 4 }, currentBounds: [[0, 0], [6144, 8192]],
        L: { latLngBounds: bounds => bounds },
        map: { hasLayer: () => true, removeLayer() {} },
        getConfigValue: () => true,
        getPerformanceNumber: (name, fallback) => Object.hasOwn(performance, name) ? performance[name] :
            name === 'idleTileWarmupBatchDelayMs' ? 0 : fallback,
        getMapTileSource: () => tileSource,
        getIdleTileWarmupCandidates: () => candidates,
        withAssetVersion: (url, version) => `${url}?v=${version}`,
        scheduleIdleTask(resolve) { idleSlices++; onIdle?.(context, idleSlices); resolve(); },
        async fetch(url, options) {
            requests.push({ url, options });
            const response = await onFetch?.(context, requests.length);
            return response ?? { ok: true, async blob() {} };
        },
        createSimpleCrsTileLayer(url, options) {
            const handlers = {};
            const layer = { url, options, handlers,
                on(type, listener) { handlers[type] = listener; },
                addTo() { layers.push(layer); },
                getContainer: () => ({ classList: { add() {} } }),
                setOpacity(opacity) { layer.opacity = opacity; }
            };
            return layer;
        },
        setTimeout, clearTimeout, queueMicrotask
    };
    vm.createContext(context);
    vm.runInContext(warmupSource, context);
    return { context, requests, layers, candidates,
        get idleSlices() { return idleSlices; },
        run: () => context.runIdleTileWarmup(1) };
}

for (const [label, options] of [
    ['desktop overview beyond display limit', { count: 161 }],
    ['mobile overview beyond display limit', { mobile: true, count: 73 }],
    ['desktop beyond warming budget', { count: 12, performance: { idleTileWarmupMaxTiles: 8 } }],
    ['mobile beyond warming budget', { mobile: true, count: 12, performance: { idleTileWarmupMobileMaxTiles: 8 } }],
    ['disabled warming budget', { count: 8, performance: { idleTileWarmupMaxTiles: 0 } }]
]) {
    test(`${label} performs zero network requests`, async () => {
        const warmup = createWarmup(options);
        await warmup.run();
        assert.deepEqual(warmup.requests, []);
        assert.equal(warmup.idleSlices, 0);
        assert.deepEqual(warmup.layers, []);
    });
}

for (const mobile of [false, true]) {
    test(`small ${mobile ? 'mobile' : 'desktop'} view warms all candidates and displays native detail`, async () => {
        const warmup = createWarmup({ mobile });
        await warmup.run();
        assert.deepEqual(warmup.requests.map(request => request.url), warmup.candidates.map(candidate => candidate.url));
        assert.equal(warmup.idleSlices, 2);
        assert.equal(warmup.layers.length, 1);
        assert.ok(warmup.requests.every(({ options }) => options.cache === 'force-cache'));
        const layer = warmup.layers[0];
        assert.equal(layer.url, 'tile/map/{z}/{x}/{y}.webp?v=native');
        assert.equal(layer.options.minNativeZoom, 0);
        assert.equal(layer.options.maxNativeZoom, 0);
        assert.equal(layer.options.sourceMaxZoom, 5);
        assert.equal(layer.options.opacity, 0);
        layer.handlers.load();
        assert.equal(layer.opacity, 1, 'native detail becomes visible only after its tiles load');
    });
}

for (const [label, navigator, allowed] of [
    ['missing navigator', undefined, false],
    ['missing connection', {}, false],
    ['missing network hint', { connection: {} }, false],
    ['unknown network', { connection: { effectiveType: 'unknown' } }, false],
    ['Mozilla fast connection', { mozConnection: { effectiveType: ' 4G ' } }, true],
    ['WebKit fast connection', { webkitConnection: { effectiveType: '4g' } }, true],
    ['slow 2G', { connection: { effectiveType: ' slow-2G ' } }, false],
    ['Mozilla 3G', { mozConnection: { effectiveType: '3g' } }, false],
    ['WebKit data saving', { webkitConnection: { effectiveType: '4g', saveData: true } }, false]
]) {
    test(`${label} ${allowed ? 'allows' : 'skips'} idle detail`, async () => {
        const warmup = createWarmup();
        warmup.context.navigator = navigator;
        await warmup.run();
        assert.equal(warmup.requests.length, allowed ? warmup.candidates.length : 0);
        assert.equal(warmup.layers.length, allowed ? 1 : 0);
    });
}

test('disabled idle detail never schedules a batch', async () => {
    const warmup = createWarmup();
    warmup.context.getConfigValue = () => false;
    await warmup.run();
    assert.equal(warmup.idleSlices, 0);
    assert.deepEqual(warmup.requests, []);
});

for (const [label, fail] of [
    ['HTTP error', () => ({ ok: false })],
    ['fetch rejection', () => { throw new Error('Network error'); }],
    ['body read failure', () => ({ ok: true, async blob() { throw new Error('Interrupted'); } })]
]) {
    for (const batch of [1, 2]) {
        test(`${label} in batch ${batch} stops idle detail without another delay or batch`, async () => {
            const warmup = createWarmup({
                count: 12,
                performance: { idleTileWarmupBatchDelayMs: 80 },
                onFetch(context, count) { if (count === batch * 4) return fail(); }
            });
            let delays = 0;
            warmup.context.setTimeout = resolve => { delays++; resolve(); };
            await warmup.run();
            assert.equal(delays, batch - 1);
            assert.equal(warmup.idleSlices, batch);
            assert.equal(warmup.requests.length, batch * 4);
            assert.equal(warmup.context.idleTileWarmupController, null);
            assert.deepEqual(warmup.layers, []);
        });
    }
}

for (const [label, cancel] of [
    ['generation cancellation', context => context.cancelIdleTileWarmup()],
    ['map switch', context => { context.currentMapData = {}; }],
    ['connection hint lost', context => { context.navigator.connection = undefined; }],
    ['data saving enabled', context => { context.navigator.connection.saveData = true; }],
    ['3G network', context => { context.navigator.connection.effectiveType = ' 3G '; }],
    ['slow network', context => { context.navigator.connection.effectiveType = '2g'; }],
    ['hidden document', context => { context.document.hidden = true; }]
]) {
    test(`${label} before first idle batch performs zero requests`, async () => {
        const warmup = createWarmup({ onIdle: cancel });
        await warmup.run();
        assert.deepEqual(warmup.requests, []);
        assert.deepEqual(warmup.layers, []);
    });
    test(`${label} during download stops subsequent batches`, async () => {
        const warmup = createWarmup({ onFetch(context, count) { if (count === 1) cancel(context); } });
        await warmup.run();
        assert.equal(warmup.requests.length, label === 'generation cancellation' ? 1 : 4);
        if (label === 'generation cancellation') assert.ok(warmup.requests[0].options.signal.aborted);
        assert.deepEqual(warmup.layers, []);
    });
    test(`${label} during the final batch prevents attaching detail`, async () => {
        const warmup = createWarmup({ count: 4, onFetch(context, count) { if (count === 1) cancel(context); } });
        await warmup.run();
        assert.equal(warmup.requests.length, label === 'generation cancellation' ? 1 : 4);
        assert.deepEqual(warmup.layers, []);
    });
}

test('cancelled generation cannot reveal a late detail-layer load', async () => {
    const warmup = createWarmup();
    await warmup.run();
    const layer = warmup.layers[0];
    warmup.context.cancelIdleTileWarmup();
    layer.handlers.load();
    await Promise.resolve();
    assert.equal(layer.opacity, undefined);
    assert.equal(warmup.context.idleDetailTileLayer, null);
});


test('invalid tile images are removed after Leaflet finishes its load callback', async () => {
    const warmup = createWarmup();
    await warmup.run();
    const layer = warmup.layers[0];
    layer.handlers.tileerror();
    layer.handlers.load();
    assert.equal(warmup.context.idleDetailTileLayer, layer);
    await Promise.resolve();
    assert.equal(warmup.context.idleDetailTileLayer, null);
    assert.equal(layer.opacity, undefined);
});

test('cancellation aborts every pending response body and settles without detail', async () => {
    const warmup = createWarmup();
    const signals = [];
    warmup.context.fetch = async (url, { signal }) => {
        signals.push(signal);
        return { ok: true, blob: () => new Promise((resolve, reject) => {
            signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
        }) };
    };
    const running = warmup.run();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(signals.length, 4);
    warmup.context.cancelIdleTileWarmup();
    await running;
    assert.ok(signals.every(signal => signal.aborted));
    assert.equal(warmup.context.idleTileWarmupController, null);
    assert.deepEqual(warmup.layers, []);
});

test('old run cleanup preserves the next generation controller', async () => {
    const warmup = createWarmup();
    let release;
    warmup.context.scheduleIdleTask = resolve => { release = resolve; };
    const running = warmup.run();
    warmup.context.cancelIdleTileWarmup();
    const replacement = new AbortController();
    warmup.context.idleTileWarmupController = replacement;
    release();
    await running;
    assert.equal(warmup.context.idleTileWarmupController, replacement);
    assert.equal(replacement.signal.aborted, false);
});


test('rescheduling aborts active optional downloads before starting a new generation', async () => {
    const warmup = createWarmup();
    const signals = [];
    warmup.context.fetch = (url, { signal }) => new Promise((resolve, reject) => {
        signals.push(signal);
        signal.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
    });
    const running = warmup.run();
    await new Promise(resolve => setImmediate(resolve));
    warmup.context.scheduleIdleTileWarmup();
    await running;
    assert.equal(signals.length, 4);
    assert.ok(signals.every(signal => signal.aborted));
    assert.equal(warmup.context.idleTileWarmupGeneration, 2);
    assert.ok(warmup.context.idleTileWarmupTimer);
    warmup.context.cancelIdleTileWarmup();
    assert.deepEqual(warmup.layers, []);
});
