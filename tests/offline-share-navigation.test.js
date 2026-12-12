const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const vm = require('node:vm');

const source = fs.readFileSync('sw.js', 'utf8');

const shellName = 'hag-shell-offline-share-test';
const navigationName = 'hag-navigation-offline-share-test';

function createWorker({ beforeDelete, basePath = '/', cached = [['index.html', 'installed shell']], fetch } = {}) {
    const workerUrl = `https://maps.hiraeth.wiki${basePath}sw.js?v=offline-share-test`;
    const keyFor = request => new URL(request.url || String(request), workerUrl).href;
    const shell = new Map(cached.map(([url, body]) => [keyFor(url), new Response(body)]));
    const stores = new Map([[shellName, shell]]);
    const listeners = new Map();
    const putCalls = [];
    vm.runInNewContext(source, {
        URL, Request, Response, console, fetch,
        caches: {
            async open(name) {
                if (!stores.has(name)) stores.set(name, new Map());
                const store = stores.get(name);
                return {
                    async match(request) { return store.get(keyFor(request))?.clone(); },
                    async put(request, response) {
                        putCalls.push(keyFor(request));
                        store.set(keyFor(request), response.clone());
                    },
                    async keys() { return Array.from(store.keys(), url => new Request(url)); },
                    async delete(request) {
                        if (beforeDelete) await beforeDelete();
                        return store.delete(keyFor(request));
                    }
                };
            }
        },
        self: {
            location: { href: workerUrl, origin: new URL(workerUrl).origin },
            addEventListener(type, listener) { listeners.set(type, listener); }
        }
    });
    return {
        keyFor, putCalls, shell, stores,
        async visit(asset) {
            const task = this.dispatch(asset);
            const response = await task.response;
            await task.lifetime;
            return response.text();
        },
        dispatch(asset) {
            let response;
            const lifetimes = [];
            // Public Request constructors cannot create navigation requests.
            const request = { url: keyFor(asset), method: 'GET', mode: 'navigate' };
            listeners.get('fetch')({
                request,
                respondWith(promise) { response = Promise.resolve(promise); },
                waitUntil(promise) { lifetimes.push(Promise.resolve(promise)); }
            });
            assert.equal(lifetimes.length, 1, 'register cache lifetime during fetch dispatch');
            return { request, response, lifetime: Promise.all(lifetimes) };
        }
    };
}

function runShareFallback(html, href) {
    const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1];
    assert.ok(script, 'uncached shares need a redirect document instead of the viewer shell');
    const current = new URL(href);
    let redirected;
    const anchor = {};
    vm.runInNewContext(script, {
        URL,
        window: { location: {
            href, search: current.search, hash: current.hash,
            replace(value) { redirected = value; }
        } },
        document: { getElementById(id) { assert.equal(id, 'open-map'); return anchor; } }
    });
    assert.equal(anchor.href, redirected, 'manual link and automatic redirect use the same target');
    return new URL(redirected);
}

for (const basePath of ['/', '/atlas/']) {
    for (const sharePath of ['share/IceBeach/', 'share/IceBeach/index.html', 'share/IceBeach']) {
        test(`offline uncached ${basePath}${sharePath} redirects to its viewer with all link state`, async () => {
            const worker = createWorker({ basePath, fetch: async () => { throw new TypeError('offline'); } });
            for (const query of ['', '?poi=Old%20Dock&src=share&stype=poi', '?region=North',
                '?line=Road', '?view=1.234,5.678,3&src=share&stype=view',
                '?poi=%3C%2Fscript%3E%3Cscript%3Ethrow%20new%20Error()%3C%2Fscript%3E']) {
                // Like browser navigation Requests, the worker URL has no fragment.
                const task = worker.dispatch(`${sharePath}${query}`);
                const response = await task.response;
                assert.equal(response.status, 200);
                assert.match(response.headers.get('content-type'), /^text\/html/);
                const html = await response.text();
                for (const fragment of ['', '#wrong-map', '#wrong-map-s=c']) {
                    const target = runShareFallback(html, worker.keyFor(`${sharePath}${query}${fragment}`));
                    assert.equal(target.pathname, basePath);
                    assert.equal(target.search, query);
                    assert.equal(target.hash, `#IceBeach${fragment.endsWith('-s=c') ? '-s=c' : ''}`);
                }
                await task.lifetime;
            }
            assert.deepEqual(worker.putCalls, [], 'do not cache a fallback as the healthy share page');
        });
    }

    test(`healthy, exact cached and 404 share navigations retain their responses at ${basePath}`, async () => {
        const share = 'share/IceBeach/?poi=Old%20Dock';
        for (const scenario of ['healthy', 'uncached-healthy', 'cached-offline', '404', 'uncached-404', '503', 'uncached-503']) {
            const worker = createWorker({
                basePath,
                cached: [['index.html', 'installed shell'], ...(scenario.startsWith('uncached') ? [] : [[share, 'cached share page']])],
                fetch: async () => {
                    if (scenario === 'cached-offline') throw new TypeError('offline');
                    return new Response(scenario.endsWith('healthy') ? 'fresh share page' : 'network error page', {
                        status: scenario.endsWith('404') ? 404 : scenario.endsWith('503') ? 503 : 200
                    });
                }
            });
            const task = worker.dispatch(share);
            const response = await task.response;
            assert.equal(response.status, scenario.endsWith('404') ? 404 : scenario.endsWith('503') ? 503 : 200);
            assert.equal(await response.text(), scenario.endsWith('healthy') ? 'fresh share page'
                : scenario.startsWith('cached') ? 'cached share page' : 'network error page');
            await task.lifetime;
            assert.equal(worker.putCalls.length, scenario.endsWith('healthy') ? 1 : 0);
        }
    });

    test(`uncached share without an installed shell retains network failures at ${basePath}`, async () => {
        for (const failure of ['offline', '503', '404']) {
            const worker = createWorker({ basePath, cached: [], fetch: async () => {
                if (failure === 'offline') throw new TypeError('offline');
                return new Response('network error page', { status: Number(failure) });
            } });
            const task = worker.dispatch('share/IceBeach/');
            if (failure === 'offline') await assert.rejects(task.response, /offline/);
            else assert.equal((await task.response).status, Number(failure));
            await task.lifetime;
            assert.deepEqual(worker.putCalls, []);
        }
    });

    test(`fallback redirects only safe share routes inside ${basePath}`, async () => {
        const worker = createWorker({ basePath, fetch: async () => { throw new TypeError('offline'); } });
        const paths = ['index.html', 'share/IceBeach/other', 'share/IceBeach/preview.jpg',
            'share/IceBeach%22%3E%3Cscript%3E/', '/elsewhere/share/IceBeach/'];
        if (basePath === '/atlas/') paths.push('/share/IceBeach/', '/atlas-other/share/IceBeach/');
        for (const path of paths) {
            const task = worker.dispatch(path);
            assert.equal(await (await task.response).text(), 'installed shell', path);
            await task.lifetime;
        }
    });
}

for (const basePath of ['/', '/atlas/']) {
    test(`viewer queries fetch the original request but use only two shell keys at ${basePath}`, async () => {
        let offline = false;
        let fetched;
        const worker = createWorker({ basePath, cached: [['./', 'root'], ['index.html', 'index']], fetch: async request => {
            fetched = request;
            if (offline) throw new TypeError('offline');
            return new Response(request.url, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
        } });
        for (const page of ['./', 'index.html']) {
            for (let i = 0; i < 40; i++) {
                const task = worker.dispatch(`${page}?poi=Dock${i}&view=1,2,3`);
                assert.equal(await (await task.response).text(), task.request.url);
                assert.equal(fetched, task.request);
                await task.lifetime;
            }
        }
        assert.deepEqual([...worker.shell.keys()].sort(), ['./', 'index.html'].map(worker.keyFor));
        assert.deepEqual(worker.putCalls, []);
        assert.equal(worker.stores.has(navigationName), false);
        offline = true;
        assert.equal(await worker.visit('./?line=Road'), 'root');
        assert.equal(await worker.visit('index.html?line=Road'), 'index');
    });

    test(`navigation eviction preserves shell assets and share state at ${basePath}`, async () => {
        let offline = false;
        const cached = [['index.html', 'installed shell'], ['./', 'viewer'],
            ...Array.from({ length: 35 }, (_, i) => [`js/app${i}.js`, 'script'])];
        const worker = createWorker({ basePath, cached, fetch: async request => {
            if (offline) throw new TypeError('offline');
            return new Response(request.url);
        } });
        const paths = Array.from({ length: 40 }, (_, i) => `share/Map${i}/?poi=Dock${i}`);
        paths.push('other/index.html?poi=A', 'other/index.html?poi=B', 'share/Map39/?poi=Other');
        for (const path of paths) assert.equal(await worker.visit(path), worker.keyFor(path));
        assert.deepEqual([...worker.stores.get(navigationName).keys()], paths.slice(-32).map(worker.keyFor));
        assert.deepEqual([...worker.shell.keys()], cached.map(([path]) => worker.keyFor(path)));

        offline = true;
        for (const path of paths.slice(-4)) assert.equal(await worker.visit(path), worker.keyFor(path));
        assert.equal(await worker.visit('other/index.html?poi=C'), 'installed shell');
        for (const path of [paths[0], 'share/Map39/?poi=Missing']) {
            const target = runShareFallback(await worker.visit(path), worker.keyFor(path + '#wrong-s=c'));
            assert.equal(target.pathname, basePath);
            assert.equal(target.search, new URL(worker.keyFor(path)).search);
            assert.equal(target.hash, path === paths[0] ? '#Map0-s=c' : '#Map39-s=c');
        }
    });
}

test('unsuitable navigation responses leave the installed HTML viewer available offline', async () => {
    const headers = { 'Content-Type': 'text/html' };
    for (const response of [
        new Response('', { headers: { ...headers, 'Content-Length': '0' } }),
        new Response(null, { status: 204, headers }),
        new Response('partial', { status: 206, headers }),
        new Response('plain text'),
        Object.defineProperty(new Response('redirect', { headers }), 'redirected', { value: true }),
        Object.defineProperty(new Response('foreign', { headers }), 'url', { value: 'https://elsewhere.test/index.html' }),
        Object.defineProperty(new Response('other page', { headers }), 'url', { value: 'https://maps.hiraeth.wiki/other.html' })
    ]) {
        let offline = false;
        const worker = createWorker({ fetch: async () => {
            if (offline) throw new TypeError('offline');
            return response;
        } });
        const task = worker.dispatch('index.html?poi=A');
        assert.equal(await task.response, response);
        await task.lifetime;
        assert.deepEqual(worker.putCalls, []);
        offline = true;
        assert.equal(await worker.visit('index.html?poi=B'), 'installed shell');
    }
});

test('navigation response is available while waitUntil still covers eviction', async () => {
    const gate = Promise.withResolvers();
    const started = Promise.withResolvers();
    const worker = createWorker({
        fetch: async () => new Response('fresh'),
        beforeDelete() { started.resolve(); return gate.promise; }
    });
    for (let i = 0; i < 32; i++) await worker.visit(`share/Map${i}/`);
    const task = worker.dispatch('share/New/');
    let finished = false;
    task.lifetime.then(() => { finished = true; });
    await started.promise;
    assert.equal(await (await task.response).text(), 'fresh');
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(finished, false);
    gate.resolve();
    await task.lifetime;
    assert.equal(worker.stores.get(navigationName).size, 32);
});

test('new runtime response takes precedence over an older exact shell entry offline', async () => {
    const path = 'share/IceBeach/?poi=Dock';
    let offline = false;
    const worker = createWorker({
        cached: [[path, 'legacy']],
        fetch: async () => {
            if (offline) throw new TypeError('offline');
            return new Response('updated');
        }
    });
    assert.equal(await worker.visit(path), 'updated');
    offline = true;
    assert.equal(await worker.visit(path), 'updated');
    assert.equal(await worker.shell.get(worker.keyFor(path)).text(), 'legacy');
});
