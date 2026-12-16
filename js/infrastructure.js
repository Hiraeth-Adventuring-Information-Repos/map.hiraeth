// The December survey is a display overlay. It never enables travel services.
window.AtlasInfrastructure = (() => {
    const id = 'Experimental-December-2026';
    const categories = [
        ['Water', 'Bec rivers', 'channel'],
        ['Sea', 'Shipping', 'sail', 'ferry'],
        ['Trails', 'Trails', 'trail'],
        ['Roads', 'Roads', 'road'],
        ['Trade', 'River trade & canals', 'river', 'canal'],
        ['Rail', 'Railways', 'rail'],
        ['Wire', 'Telegraph', 'wire'],
        ['Control', 'Iron Bash control'],
        ['Stops', 'Network places']
    ];
    const dash = { sail: '9 5', ferry: '3 4', trail: '1 4', wire: '1 8' };
    let dispose, request, syncVisibility, visible = false;

    function label(text) {
        const span = document.createElement('span');
        span.textContent = text;
        return span;
    }

    // Rates are projections for one leg, excluding transfers and delays.
    // Walking uses eight travel hours, barges ten, and trains and ships elapsed time.
    const rates = {
        road: [5, 8, 'On foot'], trail: [3, 8, 'On foot'],
        rail: [40, 24, 'Train'], ferry: [8, 24, 'Ferry'],
        sail: [10, 24, 'Sailing'], river: [5, 10, 'Riverboat'], canal: [3, 10, 'Canal boat']
    };

    function projection(mode, title, path, scale) {
        let km = 0;
        for (let i = 1; i < path.length; ++i) {
            km += Math.hypot(path[i][0] - path[i-1][0], path[i][1] - path[i-1][1]) * scale;
        }
        const distance = Math.round(km).toLocaleString('en-US') + ' km';
        if (!rates[mode]) return distance;
        const [speed, dailyHours, vehicle] = rates[mode];
        const hours = km / speed;
        // The campaign crossing includes the usual offshore conditions.
        const days = mode === 'sail' && title.startsWith('Apsley – Damietta') ? 70 : hours / dailyHours;
        let time;
        if (hours < 1) time = Math.max(1, Math.round(hours * 60)) + ' min';
        else if (days < 1) time = Number(hours.toFixed(1)) + ' hr';
        else {
            const rounded = days < 10 ? Number(days.toFixed(1)) : Math.round(days);
            time = rounded + (rounded === 1 ? ' day' : ' days');
        }
        return distance + ' · ' + vehicle + ' ≈ ' + time;
    }

    function createLayers(data, map, scale) {
        const targets = [];
        const hitWidth = window.matchMedia('(any-pointer: coarse)').matches ? 28 : 18;
        const layers = new Map(categories.map(([key]) => [key, L.layerGroup()]));
        for (const [mode, title, path] of data.paths) {
            const [key, name] = categories.find(([, , ...modes]) => modes.includes(mode));
            const group = layers.get(key);
            const rail = mode === 'rail';
            const options = {
                smoothFactor: 0.35, dashArray: dash[mode], color: data.colors[mode],
                weight: rail || mode === 'wire' ? 3 : 2
            };
            if (rail && title.startsWith('Athenaeum')) options.color = '#caafff';
            L.polyline(path, { ...options, color: '#081523', opacity: 0.65,
                weight: options.weight + 1.8, interactive: false }).addTo(group);
            L.polyline(path, { ...options, interactive: false }).addTo(group);
            // A continuous, transparent stroke also covers the gaps in dashed routes.
            const target = L.polyline(path, { weight: hitWidth, opacity: 0,
                smoothFactor: options.smoothFactor }).addTo(group);
            const heading = name + ' · ' + title;
            const estimate = projection(mode, title, path, scale);
            const content = label(heading);
            content.style.cssText = 'display:block;white-space:normal;width:max-content;max-width:min(255px,68vw)';
            const detail = document.createElement('strong');
            detail.style.display = 'block';
            detail.textContent = estimate;
            content.append(detail);
            targets.push({ target, content, path, mode, estimate });
            target.bindTooltip(content, { sticky: true });
            if (rail) L.polyline(path, { color: '#292934', weight: 2, dashArray: '1 5',
                interactive: false, smoothFactor: options.smoothFactor }).addTo(group);
        }
        // Group exact shared corridors so the upper stroke cannot mask a journey.
        const corridors = new Map();
        for (const entry of targets) {
            const key = JSON.stringify(entry.path);
            if (!corridors.has(key)) corridors.set(key, []);
            corridors.get(key).push(entry);
        }
        for (const entries of corridors.values()) {
            for (const { target, content } of entries) {
                const extra = document.createElement('span');
                extra.style.display = 'block';
                content.append(extra);
                function refresh() {
                    extra.textContent = entries.filter(other => other.target !== target &&
                        map.hasLayer(other.target) && rates[other.mode]).map(other => other.estimate).join(' · ');
                }
                target.on('mouseover', refresh);
                const popup = L.popup({ maxWidth: 270 }, target);
                target.on('click', event => {
                    if (typeof isMeasuringMultiPoint !== 'undefined' && isMeasuringMultiPoint) return;
                    refresh();
                    target.closeTooltip();
                    popup.setLatLng(event.latlng).setContent(content.cloneNode(true)).openOn(map);
                });
                target.on('remove', () => popup.remove());
            }
        }
        for (const [name, color, fillColor, rings] of data.control) {
            L.polygon(rings, { color, fillColor, weight: 1.5, fillOpacity: 0.48, interactive: false })
                .addTo(layers.get('Control'));
        }
        for (const [name, point, kind] of data.stops) {
            L.circleMarker(point, {
                radius: kind === 'capital' ? 5 : 3, color: '#182538', weight: 1,
                fillColor: kind === 'capital' ? '#fff5ad' : '#ffdf9e', fillOpacity: 1
            }).bindTooltip(label(name)).addTo(layers.get('Stops'));
        }
        return layers;
    }

    function mount(map, mapId, onVisibilityChange) {
        dispose?.();
        if (mapId !== id) return;
        const root = document.createElement('div');
        root.className = 'layer-switches';
        root.style.flexWrap = 'wrap';
        const toggle = document.createElement('button');
        toggle.type = 'button';
        toggle.id = 'layer-infrastructure';
        toggle.textContent = 'Infrastructure';
        toggle.setAttribute('aria-pressed', 'false');
        const status = document.createElement('small');
        status.setAttribute('role', 'status');
        const choices = document.createElement('div');
        choices.style.cssText = 'display:flex;flex-wrap:wrap;gap:5px';
        root.append(toggle, status, choices);
        document.querySelector('#poi-filter-container .layer-switches').after(root);
        let layers, active = false, suspended = false;
        const disabled = new Set();
        function draw() {
            if (active !== visible) {
                visible = active;
                onVisibilityChange();
            }
            toggle.setAttribute('aria-pressed', String(active));
            choices.style.display = active ? 'flex' : 'none';
            if (!layers) return;
            for (const [key, group] of layers) {
                if (active && !disabled.has(key)) group.addTo(map);
                else group.removeFrom(map);
            }
        }
        async function show() {
            suspended = false;
            active = true;
            draw();
            if (layers) return;
            status.textContent = 'Loading…';
            try {
                request ??= window.SharedUtils.fetchJsonAsset('maps/infrastructure/' + id + '.json');
                const data = await request;
                if (!root.isConnected || layers) return;
                layers = createLayers(data, map, currentMapData.scaleKilometers / currentMapData.scalePixels);
                for (const [key, name, mode] of categories) {
                    const button = document.createElement('button');
                    button.type = 'button';
                    button.dataset.network = key;
                    button.textContent = name;
                    button.style.borderLeft = '5px solid ' + (data.colors[mode] || (key === 'Control' ? '#919191' : '#ffdf9e'));
                    button.setAttribute('aria-pressed', 'true');
                    button.onclick = () => {
                        if (!disabled.delete(key)) disabled.add(key);
                        button.setAttribute('aria-pressed', String(!disabled.has(key)));
                        draw();
                    };
                    choices.append(button);
                }
                status.textContent = 'Proposed';
                draw();
            } catch {
                if (!root.isConnected) return;
                request = null;
                suspended = false;
                active = false;
                status.textContent = 'Unavailable. Select to retry.';
                draw();
            }
        }
        function hide() {
            suspended = false;
            active = false;
            draw();
        }
        // A marking toggle temporarily suspends the user's selection for this map.
        syncVisibility = showMarkings => {
            if (showMarkings && suspended) show();
            else if (!showMarkings && active) {
                suspended = true;
                active = false;
                draw();
            }
        };
        toggle.onclick = () => active ? hide() : show();
        const reset = document.getElementById('reset-layers');
        function resetLayer() {
            disabled.clear();
            for (const button of choices.children) button.setAttribute('aria-pressed', 'true');
            hide();
        }
        reset.addEventListener('click', resetLayer);
        dispose = () => {
            hide();
            reset.removeEventListener('click', resetLayer);
            root.remove();
            syncVisibility = null;
            dispose = null;
        };
        if (new URLSearchParams(location.search).get('infrastructure') === '1') show();
    }
    return {
        mount, clear: () => dispose?.(),
        get active() { return visible; },
        sync: showMarkings => syncVisibility?.(showMarkings)
    };
})();
