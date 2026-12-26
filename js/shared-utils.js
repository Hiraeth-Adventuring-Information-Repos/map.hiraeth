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
        const version = encodeURIComponent(String(versionOverride || fallbackVersion));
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
