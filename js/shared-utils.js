(function (root, factory) {
    if (typeof module === 'object' && module.exports) {
        module.exports = factory();
        return;
    }
    root.SharedUtils = factory();
}(typeof globalThis !== 'undefined' ? globalThis : this, function () {
    function isRoutingExperimentEnabled(search = '') {
        return new URLSearchParams(search).get('routing') === '1';
    }

    function withRoutingExperiment(url, search = '') {
        const value = String(url);
        if (!isRoutingExperimentEnabled(search)) return value;
        const hashIndex = value.indexOf('#');
        const pathAndQuery = hashIndex >= 0 ? value.slice(0, hashIndex) : value;
        const hash = hashIndex >= 0 ? value.slice(hashIndex) : '';
        const queryIndex = pathAndQuery.indexOf('?');
        const pathname = queryIndex >= 0 ? pathAndQuery.slice(0, queryIndex) : pathAndQuery;
        const params = new URLSearchParams(queryIndex >= 0 ? pathAndQuery.slice(queryIndex + 1) : '');
        params.set('routing', '1');
        return `${pathname}?${params}${hash}`;
    }

    function preserveRoutingExperimentLinks(document, search = '') {
        document.querySelectorAll('a[data-routing-link]').forEach(link => {
            link.setAttribute('href', withRoutingExperiment(link.getAttribute('href'), search));
        });
    }

    function withAssetVersion(url, versionOverride = '') {
        const fallbackVersion = typeof window !== 'undefined' && window.APP_ASSET_VERSION
            ? window.APP_ASSET_VERSION
            : '0';
        const fingerprint = typeof window !== 'undefined' && window.THUMBNAIL_VERSIONS?.[String(url).split(/[?#]/, 1)[0]];
        const version = encodeURIComponent(String(versionOverride || fingerprint || fallbackVersion));
        const rawUrl = String(url);
        const hashIndex = rawUrl.indexOf('#');
        const pathAndQuery = hashIndex >= 0 ? rawUrl.slice(0, hashIndex) : rawUrl;
        const hash = hashIndex >= 0 ? rawUrl.slice(hashIndex) : '';
        if (/[?&]v=[^&#]*/.test(pathAndQuery)) {
            return `${pathAndQuery.replace(/([?&])v=[^&#]*/, `$1v=${version}`)}${hash}`;
        }
        const separator = pathAndQuery.includes('?') ? '&' : '?';
        return `${pathAndQuery}${separator}v=${version}${hash}`;
    }

    async function fetchJsonAsset(url) {
        const response = await fetch(withAssetVersion(url));
        if (!response.ok) {
            throw new Error(`Failed to load ${url}: ${response.status} ${response.statusText}`);
        }
        return response.json();
    }

    const routingPayloadPromises = new Map();
    async function fetchMapAsset(url, routingEnabled = false) {
        const base = await fetchJsonAsset(url);
        if (!routingEnabled || !base.routingDataUrl) return base;
        const routingUrl = base.routingDataUrl;
        const cacheKey = withAssetVersion(routingUrl);
        if (!routingPayloadPromises.has(cacheKey)) {
            const promise = fetchJsonAsset(routingUrl).then(payload => {
                const keys = Object.keys(payload || {}).filter(key => key !== 'mapId');
                const expected = base.routingDataFields;
                if (!payload || payload.mapId !== base.id || !keys.length || keys.some(key =>
                    !['buildings', 'travelNodes', 'roads', 'lines'].includes(key) || !Array.isArray(payload[key])) ||
                    !Array.isArray(expected) || keys.length !== expected.length || expected.some(key => !keys.includes(key))) {
                    throw new Error(`Invalid routing data for ${base.id}`);
                }
                return payload;
            }).catch(error => {
                routingPayloadPromises.delete(cacheKey);
                throw error;
            });
            routingPayloadPromises.set(cacheKey, promise);
        }
        const { mapId, ...routing } = await routingPayloadPromises.get(cacheKey);
        if (mapId !== base.id) throw new Error(`Routing map mismatch for ${base.id}`);
        return { ...base, ...routing };
    }


    const filterGroupsCache = new WeakMap();

    function getOrGenerateRegionFilterGroups(regions, selectedMap) {
        // Check if explicit filter groups exist, otherwise auto-generate from data
        let regionFilterGroups = selectedMap.filterGroups && selectedMap.filterGroups.Regions;

        // Auto-generation fallback
        if (!regionFilterGroups) {
            if (filterGroupsCache.has(regions)) {
                return filterGroupsCache.get(regions);
            }

            const tempGroups = Object.create(null);
            for (let i = 0; i < regions.length; i++) {
                const region = regions[i];
                const type = region.type;
                if (!type) continue;

                const value = region.value || region.name;
                if (!value) continue;

                if (!region.value && region.name) {
                    region.value = region.name;
                }

                let group = tempGroups[type];
                if (!group) {
                    group = Object.create(null);
                    tempGroups[type] = group;
                }

                group[value] = true;
            }

            const keys = Object.keys(tempGroups);
            if (keys.length > 0) {
                regionFilterGroups = Object.create(null);
                for (let i = 0; i < keys.length; i++) {
                    const key = keys[i];
                    regionFilterGroups[key] = Object.keys(tempGroups[key]).sort();
                }
            }

            filterGroupsCache.set(regions, regionFilterGroups);
        }

        return regionFilterGroups;
    }

    // Keep references held by search and Leaflet intact. Validate the entire response
    // before mutating anything so a failed download can be retried on the next action.
    const regionDownloads = new WeakMap();
    function fetchRegionGeometry(source) {
        if (!regionDownloads.has(source)) {
            const download = fetchJsonAsset(source.regionGeometryUrl).then(payload => {
                if (payload.mapId !== source.id || payload.regions?.length !== source.regions.length ||
                    source.regions.some(({ id, coordinateCount }, i) =>
                        payload.regions[i].id !== id || payload.regions[i].coordinates?.length !== coordinateCount)) {
                    throw new Error('Unexpected boundary data');
                }
                source.regions.forEach((region, i) => {
                    const { coordinates, additionalRings } = payload.regions[i];
                    region.coordinates = coordinates;
                    if (additionalRings) region.additionalRings = additionalRings;
                    delete region.coordinateCount;
                });
                delete source.regionGeometryUrl;
            }).finally(() => regionDownloads.delete(source));
            regionDownloads.set(source, download);
        }
        return regionDownloads.get(source);
    }

    function trackInitialTiles(layer) {
        if (!globalThis.PerformanceObserver?.supportedEntryTypes?.includes('element')) return;
        const tag = ({ tile }) => tile.setAttribute('elementtiming', 'atlas-tile');
        layer.on('tileloadstart', tag);
        layer.once('load', () => layer.off('tileloadstart', tag));
    }

    function afterTilePaint(layer, hideDelayMs, dismiss) {
        const tiles = !hideDelayMs && layer?.getContainer?.()?.querySelectorAll('.leaflet-tile-loaded');
        if (tiles?.length && tiles[0].hasAttribute('elementtiming')) {
            // A decoded image can still be waiting for the compositor. Match the
            // actual tile node so buffered entries from earlier maps cannot win.
            const visible = new Set(tiles);
            const observer = new PerformanceObserver(list => {
                if (list.getEntries().some(entry => visible.has(entry.element))) finish();
            });
            const timeout = setTimeout(finish, 250);
            function finish() {
                clearTimeout(timeout);
                observer.disconnect();
                dismiss();
            }
            observer.observe({ type: 'element', buffered: true });
        } else if (tiles?.length) {
            const painted = Promise.allSettled(Array.from(tiles, tile => tile.decode?.()))
                .then(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
            // Background tabs can suspend animation frames indefinitely.
            Promise.race([painted, new Promise(resolve => setTimeout(resolve, 150))]).then(dismiss);
        } else {
            setTimeout(dismiss, hideDelayMs);
        }
    }

    function releaseGalleryThumbnails(thumbnails) {
        // Native lazy loading can compete with the first three images. Give them a
        // head start, but don't strand the rest of the gallery on a stalled request.
        function releaseThumbnails() {
            clearTimeout(timeout);
            for (const [image, src] of thumbnails.pending.splice(0)) {
                if (image.isConnected) image.src = src;
            }
        }
        const timeout = setTimeout(releaseThumbnails, 800);
        Promise.allSettled(thumbnails.eager).then(releaseThumbnails);
    }

    function prepareGalleryCard(card, entry, loadDefinition) {
        let timer;
        function cancel() {
            clearTimeout(timer);
        }
        function schedule() {
            cancel();
            if (navigator.connection?.saveData || isRoutingExperimentEnabled(location.search)) return;
            // Reuse the viewer's in-flight definition. A failed hint is retried on selection.
            timer = setTimeout(() => {
                if (card.isConnected && card.matches(':hover, :focus-visible')) {
                    loadDefinition(entry.id, entry).catch(() => {});
                }
            }, 50);
        }
        card.addEventListener('pointerenter', event => {
            if (event.pointerType === 'mouse') schedule();
        });
        card.addEventListener('focus', () => {
            if (card.matches(':focus-visible')) schedule();
        });
        for (const event of ['pointerleave', 'blur', 'click']) card.addEventListener(event, cancel);
    }

    // Only predict a small full-map level. Use the manifest even while the
    // selected map's full definition is still in flight.
    function preloadGalleryTiles(entry) {
        const source = entry.tileSource;
        if (!source?.cacheVersion || navigator.connection?.saveData) return;
        const overview = window.selectMapOverview?.(entry.id);
        const urls = [];
        if (overview) {
            urls.push(withAssetVersion(overview.url));
        } else {
            const scale = Math.min(innerWidth / entry.width, innerHeight / entry.height);
            const z = Math.max(source.minZoom, Math.round(Math.log2(scale)) + source.zoomOffset);
            const span = source.tileSize * 2 ** (source.zoomOffset - z);
            const cols = Math.ceil(entry.width / span);
            const rows = Math.ceil(entry.height / span);
            if (!(cols > 0 && rows > 0 && cols * rows <= 12 && z <= source.maxZoom)) return;
            for (let x = 0; x < cols; x++) {
                for (let y = 0; y < rows; y++) {
                    const path = source.urlTemplate.replace('{z}', z).replace('{x}', x).replace('{y}', y);
                    urls.push(withAssetVersion(path, source.cacheVersion));
                }
            }
        }
        for (const href of urls) {
            const link = document.createElement('link');
            link.rel = 'preload';
            link.as = 'image';
            link.href = href;
            link.onload = link.onerror = () => link.remove();
            document.head.appendChild(link);
        }
    }

    function debounce(func, wait) {
        let timeout;
        function debounced(...args) {
            const context = this;
            clearTimeout(timeout);
            timeout = setTimeout(() => func.apply(context, args), wait);
        }
        debounced.cancel = () => clearTimeout(timeout);
        return debounced;
    }

    return {
        isRoutingExperimentEnabled,
        withRoutingExperiment,
        preserveRoutingExperimentLinks,
        releaseGalleryThumbnails,
        prepareGalleryCard,
        preloadGalleryTiles,
        debounce,
        withAssetVersion,
        fetchJsonAsset,
        fetchMapAsset,
        fetchRegionGeometry,
        getOrGenerateRegionFilterGroups,
        trackInitialTiles,
        afterTilePaint
    };
}));
