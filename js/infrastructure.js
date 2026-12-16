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
    let dispose, request;

    function label(text) {
        const span = document.createElement('span');
        span.textContent = text;
        return span;
    }

    function createLayers(data) {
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
            L.polyline(path, options).bindTooltip(label(name + ' · ' + title), { sticky: true }).addTo(group);
            if (rail) L.polyline(path, { color: '#292934', weight: 2, dashArray: '1 5',
                interactive: false, smoothFactor: options.smoothFactor }).addTo(group);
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

    function mount(map, mapId) {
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
        let layers, active = false;
        const disabled = new Set();
        function draw() {
            toggle.setAttribute('aria-pressed', String(active));
            choices.style.display = active ? 'flex' : 'none';
            if (!layers) return;
            for (const [key, group] of layers) {
                if (active && !disabled.has(key)) group.addTo(map);
                else group.removeFrom(map);
            }
        }
        async function show() {
            active = true;
            draw();
            if (layers) return;
            status.textContent = 'Loading…';
            try {
                request ??= window.SharedUtils.fetchJsonAsset('maps/infrastructure/' + id + '.json');
                const data = await request;
                if (!root.isConnected || layers) return;
                layers = createLayers(data);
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
                request = null;
                active = false;
                status.textContent = 'Unavailable. Select to retry.';
                draw();
            }
        }
        function hide() {
            active = false;
            draw();
        }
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
            dispose = null;
        };
        if (new URLSearchParams(location.search).get('infrastructure') === '1') show();
    }
    return { mount, clear: () => dispose?.() };
})();
