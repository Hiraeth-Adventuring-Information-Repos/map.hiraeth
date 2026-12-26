import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { createStaticServer, getFirefoxRenderingState, assertFirefoxRendering } = require('../scripts/firefox_render_smoke.cjs');
const artifactRoot = path.resolve(process.env.PAGES_TEST_ROOT || 'dist');
if (!fs.existsSync(path.join(artifactRoot, 'index.html'))) throw new Error(`Missing Pages artifact: ${artifactRoot}. Run npm run build:pages first.`);

test.describe('built routing payloads', () => {
    test.use({ serviceWorkers: 'block' });
    let builtServer, builtBase;
    test.beforeAll(async () => {
        builtServer = createStaticServer(artifactRoot);
        await new Promise(resolve => builtServer.listen(0, '127.0.0.1', resolve));
        builtBase = `http://127.0.0.1:${builtServer.address().port}`;
    });
    test.afterAll(async () => { if (builtServer) await new Promise(resolve => builtServer.close(resolve)); });

    test('gallery preloads match the first three eager thumbnails', async ({ page }) => {
        await page.goto(builtBase + '/?gallery=true');
        const eager = page.locator('.map-chooser-card-media img[loading="eager"]');
        await expect(eager.first()).toBeVisible();
        const urls = await eager.evaluateAll(images => images.slice(0, 3).map(image => image.src));
        const hints = page.locator('link[rel="preload"][href*=".mini.webp"]');
        await expect(hints).toHaveCount(3);
        expect(await hints.evaluateAll(links => links.map(link => link.href))).toEqual(urls);
        await page.goto(builtBase + '/#main_continent');
        await expect(hints).toHaveCount(1);
    });

    test('gallery releases later thumbnails even if a preview stalls and restores clouds on entry', async ({ page }) => {
        await page.emulateMedia({ colorScheme: 'light' });
        const clouds = [];
        page.on('request', request => {
            if (new URL(request.url()).pathname.endsWith('/images/clouds.webp')) clouds.push(request.url());
        });
        let resume;
        const stalled = new Promise(resolve => { resume = resolve; });
        await page.route('**/maps/castgate.mini.webp*', async route => {
            await stalled;
            await route.continue();
        });
        const fourth = page.locator('.map-chooser-card-media img').nth(3);
        try {
            await page.goto(builtBase + '/?gallery=true', { waitUntil: 'domcontentloaded' });
            await fourth.waitFor({ state: 'attached' });
            expect(await fourth.getAttribute('src')).toBeNull();
            await expect(fourth).toHaveAttribute('src', /mini\.webp/);
            expect(clouds).toHaveLength(0);
        } finally {
            resume();
        }
        await page.locator('.map-chooser-card').first().click();
        await expect.poll(() => clouds.length).toBe(1);
    });

    test('Fair hover warms only data and selection starts tiles before it resolves', async ({ page }) => {
        const requests = [];
        page.on('request', request => requests.push(new URL(request.url()).pathname));
        let resume;
        const pending = new Promise(resolve => { resume = resolve; });
        await page.route('**/maps/Fair-Content.json*', async route => {
            await pending;
            await route.continue();
        });
        await page.goto(builtBase + '/?gallery=true');
        const fair = page.locator('.map-chooser-card').first();
        const tiles = () => requests.filter(path => path.includes('/tile/'));
        try {
            await expect(fair).toHaveCSS('animation-name', 'none');
            await expect(fair.locator('img')).toHaveAttribute('src', /mini\.webp\?v=[a-f0-9]{20}$/);
            await fair.hover();
            await expect.poll(() => requests.includes('/maps/Fair-Content.json')).toBe(true);
            expect(tiles()).toHaveLength(0);
            await fair.click();
            await expect.poll(() => tiles().length).toBeGreaterThan(0);
        } finally {
            resume();
        }
        await expect(page.locator('#map .leaflet-tile-loaded').first()).toBeVisible();
        expect(requests.filter(path => path === '/maps/Fair-Content.json')).toHaveLength(1);
    });

    test('Night Sky works by direct link only on mobile', async ({ page }) => {
        await page.setViewportSize({ width: 375, height: 812 });
        await page.goto(builtBase + '/?gallery=true');
        await expect(page.locator('.map-chooser-card').first()).toBeVisible();
        await expect(page.locator('a[href*="night-sky"]')).toHaveCount(0);
        await page.goto(builtBase + '/night-sky.html');
        await expect(page.locator('#site option')).toHaveCount(36);
        await expect(page.locator('#moons > div')).toHaveCount(1);
        await expect(page.locator('#moons')).toContainText('Loron');
        const signs = page.locator('#signs button');
        const months = await page.locator('#month option').allTextContents();
        await expect(signs).toHaveCount(12);
        for (const [i, month] of months.entries()) {
            const mark = signs.nth(i).locator('use');
            await expect(mark).toHaveAttribute('href', '#glyph-' + month);
            expect(await mark.evaluate(el => el.getBBox().width)).toBeGreaterThan(0);
        }
        await signs.nth(7).click();
        await expect(page.locator('#reading use')).toHaveAttribute('href', '#glyph-Mutare');
        await expect(page.locator('#printTitle use')).toHaveAttribute('href', '#glyph-Mutare');
        await page.locator('#others button').filter({ hasText: 'Whale' }).click();
        await expect(page.locator('#reading .glyph')).toBeHidden();
        await expect(page.locator('#printTitle use')).toHaveAttribute('href', '#glyph-Mutare');
        await page.selectOption('#month', 'Novnus');
        await page.selectOption('#site', 'Damietta');
        await expect(page.locator('#terrainNote')).toContainText('Damietta');
        await page.click('#prev');
        await expect(page.locator('#moment')).toContainText('30 Nocturum 79 BEC');
        await page.click('#display summary');
        await page.uncheck('#lines');
        await page.click('#calendar button:last-child');
        await expect(page.locator('#day')).toHaveValue('30');
        expect(await page.evaluate(() => document.body.scrollWidth <= innerWidth)).toBe(true);
    });

    test.describe('Atlas navigation and map tools', () => {
        test.use({ reducedMotion: 'reduce' });
        async function open(page, target = '#main_continent-s=o') {
            await page.goto(`${builtBase}/index.html${target}`);
            await page.waitForFunction(() => typeof currentImageLayer !== 'undefined' && currentImageLayer && currentlyLoadedMapId);
            await expect(page.locator('#loading-indicator')).toBeHidden();
        }

        test('December infrastructure loads on demand and clears when switching maps', async ({ page }) => {
            let requests = 0;
            page.on('request', r => { if (r.url().includes('/maps/infrastructure/')) requests++; });
            const count = prefix => page.evaluate(text => {
                let total = 0;
                map.eachLayer(layer => {
                    if (layer.getTooltip?.()?.getContent()?.textContent?.startsWith(text)) total++;
                });
                return total;
            }, prefix);
            await open(page, '#Experimental-December-2026-s=c');
            const toggle = page.locator('#layer-infrastructure');
            await expect(toggle).toHaveAttribute('aria-pressed', 'false');
            expect(requests).toBe(0);
            await page.evaluate(() => { unlockAdvancedControls('test'); setMapBlurbVisible(false); });
            await page.locator('#toggle-filters-btn').click();
            await toggle.click();
            await expect.poll(() => count('Railways ·')).toBe(23);
            await expect.poll(() => count('Shipping · Apsley – Damietta')).toBe(1);
            await page.locator('[data-network="Rail"]').click();
            await expect.poll(() => count('Railways ·')).toBe(0);
            expect(await count('Telegraph ·')).toBe(23);
            await page.locator('#reset-layers').click();
            await expect.poll(() => count('Telegraph ·')).toBe(0);
            await toggle.click();
            await expect.poll(() => count('Railways ·')).toBe(23);
            expect(requests).toBe(1);
            await page.evaluate(() => loadMap('Astrousia'));
            await expect(toggle).toHaveCount(0);
            expect(await count('Railways ·')).toBe(0);
            await open(page, '?infrastructure=1#Experimental-December-2026-s=c');
            await expect.poll(() => count('Shipping · Apsley – Damietta')).toBe(1);
        });

        test('December crossing has a wide invisible target and hides with places and boundaries', async ({ page }) => {
            await open(page, '?infrastructure=1#Experimental-December-2026-s=c');
            const master = page.locator('#toggle-markers-btn');
            const layer = page.locator('#layer-infrastructure');
            await expect(page.locator('[data-network="Rail"]')).toHaveCount(1);
            await expect(master).toHaveAttribute('aria-label', 'Hide places and boundaries');
            const point = await page.evaluate(() => {
                unlockAdvancedControls('test');
                setMapBlurbVisible(false);
                const midpoint = [3782.324, 10855.586];
                map.setView(midpoint, -1, { animate: false });
                const pos = map.latLngToContainerPoint(midpoint);
                const box = map.getContainer().getBoundingClientRect();
                // Six pixels off the centerline, beyond the painted stroke.
                return [box.x + pos.x - 4, box.y + pos.y + 5];
            });
            await page.mouse.move(...point);
            await expect(page.locator('.leaflet-tooltip').filter({ hasText: 'Apsley – Damietta' })).toContainText('70 days');
            await page.mouse.click(...point);
            await expect(page.locator('.leaflet-popup-content')).toContainText('70 days');
            await master.click();
            await expect(layer).toHaveAttribute('aria-pressed', 'false');
            await expect(page.locator('.leaflet-popup')).toHaveCount(0);
            await expect(page.locator('#mobile-markers-btn')).toHaveAttribute('aria-pressed', 'false');
            await expect(master).toHaveAttribute('aria-label', 'Show places and boundaries');
            await master.click();
            await expect(layer).toHaveAttribute('aria-pressed', 'true');
            await page.mouse.move(...point);
            await expect(page.locator('.leaflet-tooltip').filter({ hasText: 'Apsley – Damietta' })).toContainText('70 days');
            await page.locator('#toggle-filters-btn').click();
            await page.locator('[data-network="Rail"]').click();
            await page.locator('#layer-places').click();
            await expect(layer).toHaveAttribute('aria-pressed', 'true');
            await page.locator('#layer-regions').click();
            await expect(layer).toHaveAttribute('aria-pressed', 'false');
            await page.locator('#layer-regions').click();
            await expect(layer).toHaveAttribute('aria-pressed', 'true');
            await expect(page.locator('[data-network="Rail"]')).toHaveAttribute('aria-pressed', 'false');
            await layer.click();
            await page.locator('#close-layers').click();
            await master.click();
            await master.click();
            await expect(layer).toHaveAttribute('aria-pressed', 'false');
        });

        test('overview preloads match the visible tile URLs and skip custom views', async ({ page }) => {
            await page.setViewportSize({ width: 1440, height: 900 });
            for (const id of ['main_continent', 'Experimental-December-2026']) {
                await page.goto('about:blank'); // A hash-only navigation reuses the previous document's preload links.
                await open(page, '#' + id);
                const urls = await page.evaluate(() => ({
                    hints: [...document.querySelectorAll('link[rel="preload"][href^="tile/"]')].map(link => link.href).sort(),
                    tiles: [...document.querySelectorAll('#map .map-tile-layer .leaflet-tile-loaded')].map(img => img.src).sort()
                }));
                expect(urls.hints.length).toBeGreaterThan(0);
                expect(urls.hints).toEqual(urls.tiles);
            }
            await open(page, '?view=1000,1000,0#main_continent');
            await expect(page.locator('link[rel="preload"][href^="tile/"]')).toHaveCount(0);
        });

        test('hidden December regions stay searchable and recover after a failed boundary request', async ({ page }) => {
            let requests = 0;
            await page.route('**/maps/geometry/*.json*', route => ++requests === 1 ? route.abort() : route.continue());
            await open(page, '#Experimental-December-2026');
            const id = await page.evaluate(() => {
                const results = [];
                const region = allMapRegions[0].regionData;
                searchMapRegions(region.name.toLowerCase(), results, true);
                return results.some(result => result.title === region.name) && region.id;
            });
            expect(id).toBeTruthy();
            expect(requests).toBe(0);
            await page.locator('#toggle-filters-btn').click();
            await page.locator('#layer-regions').click();
            await expect.poll(() => requests).toBe(1);
            await expect.poll(() => page.evaluate(() => regionsVisible)).toBe(false);
            await page.evaluate(id => focusRegion(id), id);
            await expect.poll(() => page.evaluate(() => allMapRegions[0].isPopupOpen())).toBe(true);
            await page.evaluate(id => focusRegion(id), id);
            expect(requests).toBe(2);
        });

        test('December world opens unmarked and can show island chains together', async ({ page }) => {
            await open(page, '#Experimental-December-2026-s=c');
            const state = () => page.evaluate(() => ({
                id: currentlyLoadedMapId,
                places: markersVisible,
                boundaries: regionsVisible,
                roads: map.hasLayer(currentRoadGroup)
            }));
            await expect.poll(state).toEqual({
                id: 'Experimental-December-2026', places: false, boundaries: false, roads: false
            });
            // The southern island crosses row 49 at native zoom. A row count
            // derived from the overview alone would request a negative tile.
            await page.evaluate(() => map.setView([1860, 12866], 2, { animate: false }));
            await expect(page.locator('.leaflet-tile-loaded[src*="Experimental-December-2026/7/100/49.webp"]').first()).toBeVisible();
            await page.evaluate(() => map.setView([5980, 8350], 1, { animate: false }));
            await expect(page.locator('.leaflet-tile-loaded[src*="Experimental-December-2026/6/32/8.webp"]').first()).toBeVisible();
            await page.evaluate(() => document.querySelector('#toggle-markers-btn').click());
            await expect.poll(state).toMatchObject({ places: true, boundaries: true, roads: true });
            await expect.poll(() => page.evaluate(() => currentRegionGroup.getLayers().some(p =>
                p.regionData.additionalRings?.length > 1 &&
                p.getLatLngs().length === p.regionData.additionalRings.length + 1
            ))).toBe(true);
        });

        async function expectReachable(control) {
            await expect(control).toBeVisible();
            await expect.poll(() => control.evaluate(el => {
                const { x, y, width, height } = el.getBoundingClientRect();
                return [0.15, 0.5, 0.85].every(fraction =>
                    el.contains(document.elementFromPoint(x + width * fraction, y + height / 2)));
            })).toBe(true);
        }

        test('detail-only matches share one heading and clearing keeps focus in search', async ({ page }) => {
            await open(page, '#castgate-s=o');
            const search = page.locator('#poi-search-input');
            const clear = page.locator('#search-refine-clear-btn');
            await expect(clear).toBeHidden();
            await search.fill('gate');
            await expect(page.locator('.search-results-summary')).toHaveText([/Matches in details/]);
            await clear.click();
            await expect(search).toHaveValue('');
            await expect(search).toBeFocused();
            await expect(clear).toBeHidden();
        });

        test('a collapsed branch is hidden until reopening the Atlas restores keyboard focus', async ({ page }) => {
            await open(page, '#castgate-s=o');
            const row = page.locator('#map-list .active .folder-main-action');
            await page.locator('[data-disclosure="Fair"]').click();
            await expect(row).toBeHidden();
            await expect(page.locator("#atlas-path")).toHaveCount(0);
            const toggle = page.locator('#toggle-sidebar-btn');
            await toggle.click();
            await expect(toggle).toHaveAccessibleName('Expand Maps sidebar');
            await expect.poll(() => toggle.evaluate(el => {
                const icon = el.querySelector('.ui-icon').getBoundingClientRect();
                const button = el.getBoundingClientRect();
                return Math.abs(icon.x + icon.width / 2 - button.x - button.width / 2) < 1 && button.width === button.height;
            })).toBe(true);
            await toggle.press('Enter');
            await expect(row).toBeFocused();
            await page.locator('#atlas-find').fill('2025');
            await expect(page.locator('#map-list [data-map-id]:visible')).toHaveCount(1);
            await page.locator('#atlas-find').fill('');
            await expect(row).toBeVisible();
        });

        test('Gallery preserves zoom through resize and history restores each map viewport', async ({ page }) => {
            await open(page);
            const view = () => page.evaluate(() => [map.getCenter().lat, map.getCenter().lng, map.getZoom()]);
            await page.evaluate(() => map.setView([2000, 4444], -1, { animate: false }));
            await page.locator('#sidebar-back-to-chooser').click();
            await page.setViewportSize({ width: 1280, height: 800 });
            await page.keyboard.press('Escape');
            await expect(page.locator('#sidebar-back-to-chooser')).toBeFocused();
            await expect.poll(view).toEqual([2000, 4444, -1]);
            expect((await page.locator('#sidebar').boundingBox()).width).toBe(286);
            await page.locator('#map-list [data-map-id="IceBeach"] .folder-main-action').click();
            await expect(page).toHaveTitle(/IceBeach/);
            await expect(page.locator('#loading-indicator')).toBeHidden();
            await page.goBack();
            await expect(page).toHaveTitle(/Fair/);
            await expect.poll(view).toEqual([2000, 4444, -1]);
            await page.locator('#fit-map-btn').click();
            await expect.poll(() => page.evaluate(() => map.getZoom() - currentOverviewZoom)).toBeCloseTo(0, 4);
        });

        test('returning to a deep archive card restores its branch, position and focus', async ({ page }) => {
            await page.setViewportSize({ width: 390, height: 844 });
            await page.goto(`${builtBase}/index.html?gallery=true`);
            await page.locator('.map-chooser-archive-summary').click();
            const card = page.locator('.map-chooser-card[data-map-id="DEV-2025-08-Fair-Content"]');
            await card.click();
            await expect(page).toHaveTitle(/Fair Test Map/);
            await page.locator('#mobile-sheet-launcher-btn').click();
            await expect(page.locator('#map-list .active')).toBeInViewport({ ratio: 0.95 });
            await page.locator('#mobile-atlas-close-btn').click();
            await page.goBack();
            await expect(card).toBeFocused();
            await expect(card).toBeInViewport({ ratio: 0.94 });
            await expectReachable(page.locator('#gallery-find'));
        });

        test('the closest stacked pins can be selected and edge popups clear the controls', async ({ page }) => {
            await page.setViewportSize({ width: 1366, height: 768 });
            await open(page);
            await page.evaluate(() => allMapMarkersByName.get('Port Orford').openPopup());
            await expect.poll(() => page.evaluate(() => {
                const popup = document.querySelector('.leaflet-popup').getBoundingClientRect();
                return popup.left - document.querySelector('#map-controls-container').getBoundingClientRect().right;
            })).toBeGreaterThan(0);
            await page.locator('#fit-map-btn').click();
            const pins = () => page.evaluate(() => allMapMarkers.map(marker => marker.getLatLng()));
            const before = await pins();
            const pair = await page.locator('img[alt="Delphi marker"]').boundingBox();
            const spread = () => page.mouse.click(pair.x + pair.width / 2, pair.y + pair.height / 2);
            const choices = page.locator('.pin-fan button');
            await spread();
            await expect(choices).toHaveText(['Mt. Primo', 'Delphi']);
            await expect(page.locator('img[alt="Delphi marker"]')).toBeHidden();
            await expect(page.locator('img[alt="Mt. Primo marker"]')).toBeHidden();
            expect(await pins()).toEqual(before);
            await page.keyboard.press('Escape');
            await expect(choices).toHaveCount(0);
            await expect(page.locator('.poi-custom-icon:focus')).toHaveCount(1);
            await spread();
            await expectReachable(choices.first());
            await choices.first().click();
            await expect(page.locator('.leaflet-popup h3')).toHaveText('Mt. Primo');
            await expect(choices).toHaveCount(0);
            expect(await pins()).toEqual(before);
            await page.evaluate(() => allMapMarkersByName.get('Delphi').openPopup());
            await expect(page.locator('.leaflet-popup h3')).toHaveText('Delphi');
            await expect(page.locator('.pin-fan, .nearby-places')).toHaveCount(0);
        });

        test.describe('touch input', () => {
            test.use({ hasTouch: true, viewport: { width: 320, height: 568 } });

            test('a crowded city tap offers named pins, dismisses on pan and keeps each target usable', async ({ page }) => {
                await open(page, '#The-Port-City-of-Stomion-s=c');
                const point = await page.evaluate(() => {
                    const icons = [...document.querySelectorAll('.poi-custom-icon')];
                    return icons.map(icon => {
                        const box = icon.getBoundingClientRect();
                        const x = box.x + box.width / 2, y = box.y + box.height / 2;
                        const count = document.elementsFromPoint(x, y).filter(el => icons.includes(el)).length;
                        return { x, y, count };
                    }).sort((a, b) => b.count - a.count)[0];
                });
                expect(point.count).toBeGreaterThan(5);
                const choices = page.locator('.pin-fan button');
                await page.touchscreen.tap(point.x, point.y);
                await expect(choices).toHaveCount(point.count);
                for (const button of await choices.all()) await expectReachable(button);
                for (const name of ["THE ARTISAN'S GUILD", "THE ARTISAN'S MARKET"]) {
                    const label = choices.filter({ hasText: name }).locator('span');
                    expect(await label.evaluate(el => el.scrollHeight <= el.clientHeight)).toBe(true);
                }
                await page.evaluate(() => map.panBy([0, 8], { animate: false }));
                await expect(choices).toHaveCount(0);
                await expect(page.locator('.poi-custom-icon[hidden]')).toHaveCount(0);
                await page.touchscreen.tap(point.x, point.y - 8);
                const last = choices.last();
                const name = await last.textContent();
                await last.tap();
                await expect(page.locator('.leaflet-popup h3')).toHaveText(name);
                await expect(choices).toHaveCount(0);
            });
        });

        test('Clear preserves layers and scope, with explicit recovery for hidden matches', async ({ page }) => {
            await open(page);
            const search = page.locator('#poi-search-input');
            await page.locator('#search-refine-filters-btn').click();
            const settlements = page.locator('input[value="Settlements"]');
            await settlements.uncheck();
            await page.locator('#close-layers').click();
            await search.fill('Port Orford');
            await expect(page.locator('.hidden-match')).toContainText('Settlements');
            await page.locator('#search-refine-clear-btn').click();
            await expect(settlements).not.toBeChecked();
            await search.fill('Port Orford');
            await page.locator('.hidden-match').click();
            await expect(settlements).toBeChecked();
            await page.locator('#search-scope-atlas-btn').click();
            await expect(page.locator('#search-scope-atlas-btn')).toHaveAttribute('aria-pressed', 'true');
            await page.locator('#search-refine-clear-btn').click();
            await expect(page.locator('#search-scope-atlas-btn')).toHaveAttribute('aria-pressed', 'true');
            await search.fill('gora sirota');
            await expect(page.locator('.search-result-label').first()).toHaveText('Gorá-Sirotá');
            await search.press('Escape');
            await expect(search).toBeFocused();
            await search.press('Escape');
            await expect(page.locator('#map')).toBeFocused();
        });

        test('the overview follows zoom until the visitor chooses its state', async ({ page }) => {
            await page.setViewportSize({ width: 390, height: 844 });
            await open(page);
            const toggle = page.locator('.leaflet-control-minimap-toggle-display');
            await expect(toggle).toHaveText('Overview');
            await expectReachable(toggle);
            expect(await toggle.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
            await page.evaluate(() => map.zoomIn(1, { animate: false }));
            await expect(toggle).toHaveAttribute('aria-expanded', 'true');
            await toggle.click();
            await page.evaluate(() => map.zoomIn(1, { animate: false }));
            await expect(toggle).toHaveAttribute('aria-expanded', 'false');
            await toggle.press('Enter');
            await page.evaluate(() => fitWholeMap());
            await expect(toggle).toHaveAttribute('aria-expanded', 'true');
        });

        test('a narrow desktop keeps the search controls reachable with both panels open', async ({ page }) => {
            await page.setViewportSize({ width: 1100, height: 720 });
            await open(page);
            await expect(page.locator('.leaflet-control-minimap img').first()).toHaveCSS('visibility', 'hidden');
            await page.evaluate(() => allMapMarkersByName.get('Port Orford').openPopup());
            await page.locator('.popup-detail-expand').click();
            await page.locator('#feature-detail-layout-btn').click();
            await expect(page.locator('#feature-detail-sheet')).toHaveClass(/docked/);
            await expectReachable(page.locator('#poi-search-input'));
            await expectReachable(page.locator('#search-refine-filters-btn'));
            await expectReachable(page.locator('#search-scope-atlas-btn'));
        });

        test('a deep-linked phone popup and Focus on map stay inside the usable area', async ({ page }) => {
            await page.setViewportSize({ width: 320, height: 568 });
            await open(page, '?poi=Stomion#main_continent-s=c');
            const details = page.locator('.leaflet-popup .popup-detail-expand');
            await expectReachable(details);
            await expectReachable(page.locator('.leaflet-popup .share-btn'));
            await expectReachable(page.locator('.leaflet-popup-close-button'));
            await expectReachable(page.locator('.popup-map-jump a'));
            await expect(page.locator('.pin-fan')).toHaveCount(0);
            const view = () => page.evaluate(() => [map.getCenter().lat, map.getCenter().lng, map.getZoom()]);
            const before = await view();
            const reader = page.locator('#feature-detail-sheet');
            await details.click();
            await expect(reader).toHaveAttribute('aria-modal', 'true');
            await expect(page.locator('#map-container')).toHaveJSProperty('inert', true);
            expect(await reader.boundingBox()).toEqual({ x: 0, y: 0, width: 320, height: 568 });
            await expect(page.locator('#feature-detail-layout-btn')).toBeHidden();
            await page.getByRole('button', { name: 'Back to map' }).click();
            await expect(details).toBeFocused();
            await expect(page.locator('.leaflet-popup h3')).toHaveText('Stomion');
            expect(await view()).toEqual(before);
            await details.click();
            await page.keyboard.press('Escape');
            await expect(details).toBeFocused();
            await details.click();
            await page.locator('.sidebar-detail-focus-action').click();
            await expect(page.locator('#feature-detail-sheet')).toBeHidden();
            await expectReachable(details);
        });

        test('a long place name still leaves room for the actions on a short landscape screen', async ({ page }) => {
            await page.setViewportSize({ width: 568, height: 320 });
            await open(page, '#The-Port-City-of-Stomion-s=c');
            await page.evaluate(() => allMapMarkersByName.get('Wolgari Trading Company Dock and House of Trade').openPopup());
            await expectReachable(page.locator('.leaflet-popup .popup-detail-expand'));
            await expectReachable(page.locator('.leaflet-popup .share-btn'));
            expect(await page.locator('.leaflet-popup-content').evaluate(el => el.scrollHeight <= el.clientHeight + 1)).toBe(true);
        });

        test('the Guide keeps its tabs and the full close button on narrow phones', async ({ page }) => {
            await page.setViewportSize({ width: 320, height: 568 });
            await open(page);
            const close = page.locator('#close-about-modal-btn');
            const tabs = page.locator('#about-modal .tab-btn');
            await page.locator('#mobile-tools-launcher-btn').click();
            await page.locator('#mobile-help-btn').click();
            for (const width of [320, 360, 390]) {
                await page.setViewportSize({ width, height: 568 });
                await expectReachable(close);
                const box = await close.boundingBox();
                expect(box.x + box.width).toBeLessThanOrEqual(width);
                for (const tab of await tabs.all()) {
                    await expectReachable(tab);
                    await tab.click();
                    await expect(tab).toHaveClass(/active/);
                    expect(await page.locator('.modal-body').evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
                }
            }
            await close.click();
            await expect(page.locator('#about-modal')).toBeHidden();
        });

        test('tablet and landscape keep the Atlas modal and the first search result reachable', async ({ page }) => {
            await page.setViewportSize({ width: 769, height: 900 });
            await open(page);
            const atlas = page.locator('#mobile-sheet-launcher-btn');
            await atlas.click();
            await expect(page.locator('#map-container')).toHaveJSProperty('inert', true);
            await page.locator('#theme-checkbox').press('Tab');
            await expect(page.locator('#sidebar-back-to-chooser')).toBeFocused();
            await page.keyboard.press('Escape');
            await expect(atlas).toBeFocused();
            await page.setViewportSize({ width: 667, height: 375 });
            await page.locator('#mobile-search-launcher-btn').click();
            await page.locator('#poi-search-input').fill('gora');
            await expectReachable(page.locator('.search-result-item').first());
            await expectReachable(page.locator('#mobile-search-card-close-btn'));
        });

        test('phone coordinates can be pinned and a finished measurement can be cleared', async ({ page }) => {
            await page.setViewportSize({ width: 390, height: 844 });
            await open(page);
            const tools = page.locator('#mobile-tools-launcher-btn');
            await page.evaluate(() => allMapMarkersByName.get('Port Orford').openPopup());
            await tools.click();
            await page.locator('#mobile-coords-btn').click();
            await expectReachable(page.locator('#pin-coordinates'));
            await page.locator('#pin-coordinates').click();
            const value = page.locator('#coordinate-display > span');
            const pinned = await value.textContent();
            await page.evaluate(() => map.panBy([45, 35], { animate: false }));
            await expect(value).toHaveText(pinned);
            await page.locator('#pin-coordinates').click();
            await expect(value).not.toHaveText(pinned);
            await tools.click();
            await page.locator('#mobile-measure-btn').click();
            await page.evaluate(() => {
                addMeasurementPoint(L.latLng(2000, 2222));
                addMeasurementPoint(L.latLng(2400, 2840));
            });
            await page.locator('#measurement-finish').click();
            await expect(page.locator('#measure-total')).toContainText('km');
            await page.getByRole('button', { name: 'Clear measurement' }).click();
            await expect(page.locator('#measurement-controls')).toBeHidden();
            expect(await page.evaluate(() => measurementLayerGroup.getLayers().length)).toBe(0);
        });
    });

    test('one overview covers the narrow map and minimap until detail is needed', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        // The fixture sets no-store, so verify that all consumers use one versioned URL.
        const requested = new Set();
        page.on('request', request => {
            const url = new URL(request.url());
            if (/\/(maps\/Fair-Content.*\.webp|tile\/main_continent\/.*)$/.test(url.pathname)) requested.add(url.pathname + url.search);
        });
        await page.goto(`${builtBase}/index.html`);
        const overview = page.locator('#map .map-preview-layer');
        const detail = page.locator('#map .map-tile-layer .leaflet-tile-loaded');
        await expect(overview).toBeVisible();
        await expect(page.locator('#loading-indicator')).toBeHidden();
        await expect(overview).toHaveJSProperty('naturalWidth', 512);
        await expect(overview).toHaveJSProperty('naturalHeight', 384);
        await expect(overview).toHaveAttribute('src', /Fair-Content\.overview\.webp/);
        await expect(page.locator('.leaflet-control-minimap .leaflet-image-layer')).toHaveAttribute('src', await overview.getAttribute('src'));
        const expected = '/maps/Fair-Content.overview.webp?v=' + await page.evaluate(() => window.APP_ASSET_VERSION);
        expect([...requested]).toEqual([expected]);

        await page.evaluate(() => map.setZoom(-3, { animate: false }));
        await expect(detail.first()).toBeVisible();
        await expect(detail.first()).toHaveAttribute('src', /tile\/main_continent\/2\//);
        await page.evaluate(() => map.fitBounds(currentBounds, { animate: false }));
        await expect(detail).toHaveCount(0);
        await expect(overview).toBeVisible();
        await page.setViewportSize({ width: 1200, height: 900 });
        await expect(detail.first()).toBeVisible();
        await page.setViewportSize({ width: 390, height: 844 });
        await expect(detail).toHaveCount(0);
        await expect(overview).toBeVisible();
        expect([...requested].filter(url => url.startsWith('/maps/'))).toEqual([expected]);
    });

    test('a failed overview restores ordinary tiles and usable controls', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        let failed = false;
        await page.route('**/maps/Fair-Content.overview.webp*', route => {
            failed = true;
            return route.fulfill({ status: 503, body: 'Unavailable' });
        });
        await page.goto(`${builtBase}/index.html`);
        await expect(page.locator('#map .leaflet-tile-loaded[src*="tile/main_continent/1/"]').first()).toBeVisible();
        await expect(page.locator('#loading-indicator')).toBeHidden();
        expect(failed).toBe(true);
        await page.evaluate(() => map.setZoom(-3, { animate: false }));
        await expect(page.locator('#map .leaflet-tile-loaded[src*="tile/main_continent/2/"]').first()).toBeVisible();
    });

    test('Retry remains usable when both previews and all tiles fail', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        const raster = /\/(?:maps\/Fair-Content\.(?:mini|overview)\.webp|tile\/main_continent\/)/;
        await page.route(raster, route => route.fulfill({ status: 503, body: 'Unavailable' }));
        await page.goto(`${builtBase}/index.html`);
        const retry = page.getByRole('button', { name: 'Retry', exact: true });
        await expect(retry).toBeVisible();
        await page.unroute(raster);
        await retry.click();
        await expect(page.locator('#loading-indicator')).toBeHidden();
        await expect(page.locator('.map-preview-layer')).toHaveJSProperty('naturalWidth', 512);
        expect(errors).toEqual([]);
    });

    test('resizing after a network downgrade cannot expand the optional detail layer', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'connection', { value: { effectiveType: '4g' } });
        });
        const nativeRequests = [];
        page.on('request', request => {
            if (request.url().includes('/tile/main_continent/5/')) nativeRequests.push(request.url());
        });
        await page.goto(`${builtBase}/index.html?view=3072,4096,-1#main_continent-s=c`);
        await page.waitForFunction(() => typeof idleDetailTileLayer !== 'undefined' &&
            idleDetailTileLayer?.options.opacity === 1, null, { timeout: 20000 });
        expect(nativeRequests.length).toBeGreaterThan(0);
        await page.evaluate(() => { navigator.connection.effectiveType = '3g'; });
        nativeRequests.length = 0;
        await page.setViewportSize({ width: 650, height: 844 });
        await page.waitForFunction(() => map.getSize().x === 650 && !idleDetailTileLayer);
        expect(nativeRequests).toEqual([]);
        // Foreground zoom still needs full detail on a slow network.
        await page.evaluate(() => map.setZoom(0, { animate: false }));
        await expect(page.locator('.map-tile-layer .leaflet-tile-loaded[src*="tile/main_continent/5/"]').first()).toBeVisible();
    });

    test('atlas index Retry survives a late preview and repeated failures with the sidebar intact', async ({ page }) => {
        let failAtlas = true;
        await page.route('**/maps/atlas-index.json*', route => failAtlas
            ? route.fulfill({ status: 503, body: 'Unavailable' })
            : route.continue());
        let releasePreview;
        const previewGate = new Promise(resolve => { releasePreview = resolve; });
        await page.route('**/maps/Fair-Content.mini.webp*', async route => {
            await previewGate;
            await route.continue();
        });

        await page.goto(`${builtBase}/index.html`, { waitUntil: 'domcontentloaded' });
        const retry = page.getByRole('button', { name: 'Retry', exact: true });
        await expect(retry).toBeFocused();
        releasePreview();
        await expect(page.locator('html')).toHaveClass(/bootstrap-map-preview-ready/);
        await expect(page.locator('#loading-indicator .loading-text')).toBeVisible();
        await expect(retry).toHaveAccessibleDescription(/map list.*Retry/i);
        await expect(page.locator('#sidebar #map-list')).toBeAttached();
        await retry.click();
        await expect(retry).toBeFocused();
        failAtlas = false;
        await retry.click();

        await expect(page.locator('#loading-indicator')).toBeHidden();
        await expect(page.locator('#sidebar #map-list').getByRole('button', { name: 'Astrousia', exact: true })).toBeVisible();
        await page.waitForFunction(() => currentlyLoadedMapId === 'main_continent');
    });

    test.describe('Back during a map switch', () => {
        const city = 'The-Port-City-of-Stomion';
        const fair = 'main_continent';

        async function expectMap(page, id) {
            await page.waitForFunction(id => location.hash.startsWith('#' + id + '-s=') &&
                currentlyLoadedMapId === id && currentMapData?.id === id &&
                currentImageLayer && map.hasLayer(currentImageLayer), id);
            await expect(page.locator('#loading-indicator')).toBeHidden();
        }

        async function holdCitySwitch(page) {
            let capture;
            const pending = new Promise(resolve => { capture = resolve; });
            await page.route(`**/maps/${city}.json*`, capture, { times: 1 });
            await page.evaluate(id => navigateToMap(id), city);
            return pending;
        }

        for (const outcome of ['success', 'failure']) {
            test(`Fair stays mounted after a late ${outcome} and Forward opens Stomion`, async ({ page }) => {
                await page.goto(`${builtBase}/index.html`);
                await expectMap(page, fair);
                const route = await holdCitySwitch(page);
                await page.goBack();
                await expectMap(page, fair);
                if (outcome === 'success') await route.continue();
                else await route.fulfill({ status: 503, body: 'Unavailable' });
                await page.waitForFunction(id => !mapDefinitionPromiseCache.has(id), city);
                await expectMap(page, fair);
                await page.goForward();
                await expectMap(page, city);
            });
        }

        test('Back to the gallery cancels a pending selection and closing restores Fair', async ({ page }) => {
            await page.goto(`${builtBase}/index.html?gallery=true`);
            await page.locator(`.map-chooser-card[data-map-id="${fair}"]`).click();
            await expectMap(page, fair);
            await page.goBack();
            await expect(page.locator("#gallery-find")).toBeVisible();
            const route = await holdCitySwitch(page);
            await page.goBack();
            await expect(page.locator(`.map-chooser-card[data-map-id="${fair}"]`)).toBeFocused();
            await expect(page.locator('#map-bootstrap-preview')).toHaveCount(0);
            await route.continue();
            await page.waitForFunction(id => !mapDefinitionPromiseCache.has(id), city);
            await expect(page.locator('#loading-indicator')).toBeHidden();
            expect(await page.evaluate(() => [loadingMapId, loadingProgressInterval, currentlyLoadedMapId]))
                .toEqual([null, null, fair]);
            await page.keyboard.press("Escape");
            await expectMap(page, fair);
        });
    });

    for (const asset of ['maps/atlas-index.json', 'js/libs/lucide.min.js']) {
        test(`gallery startup recovers after a failed ${asset} request`, async ({ page }) => {
            const pattern = `**/${asset}*`;
            await page.route(pattern, route => route.fulfill({ status: 503, body: 'Unavailable' }));
            await page.goto(`${builtBase}/index.html?gallery=true`);
            const retry = page.getByRole('button', { name: 'Retry', exact: true });
            await expect(retry).toBeFocused();
            await page.unroute(pattern);
            await retry.click();
            await expect(page.locator('#map-chooser .map-chooser-card').first()).toBeVisible();
            await expect(page.locator('#loading-indicator')).toBeHidden();
            expect(new URL(page.url()).searchParams.get('gallery')).toBe('true');
        });
    }

    for (const mobile of [false, true]) {
        test.describe(() => {
            test.use({ hasTouch: mobile });
            test(`linked maps wait for activation on ${mobile ? 'mobile 3G' : 'desktop'}`, async ({ page }) => {
                // Castgate fits a single overview even in a 1280 × 720 desktop window.
                await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 900 });
                if (mobile) {
                    await page.addInitScript(() => {
                        Object.defineProperty(navigator, 'connection', { value: { effectiveType: '3g' } });
                    });
                }
                const requests = [];
                page.on('request', request => {
                    const pathname = new URL(request.url()).pathname;
                    if (/^\/(?:maps|tile)\/(?:castgate|The-Port-City-of-Stomion)[./]/.test(pathname)) requests.push(pathname);
                });
                await page.goto(`${builtBase}/index.html`);
                await page.waitForFunction(() => currentlyLoadedMapId === 'main_continent');
                await expect(page.locator('#loading-indicator')).toBeHidden();
                await page.evaluate(() => focusPOI('Castgate'));
                const link = page.locator('[data-linked-map-id="castgate"]');
                await expect(link).toBeVisible();
                // Cross the idle callback deadline and its setTimeout fallback before activating the link.
                await page.waitForTimeout(1200);
                expect(requests).toEqual([]);

                if (mobile) await link.tap();
                else await link.press('Enter');
                await page.waitForFunction(() => currentlyLoadedMapId === 'castgate');
                await expect(page.locator('#loading-indicator')).toBeHidden();
                if (mobile) {
                    const overview = page.locator('.map-preview-layer[src*="castgate.overview.webp"]');
                    await expect(overview).toBeVisible();
                    await expect(overview).toHaveJSProperty('naturalWidth', 512);
                    expect([...new Set(requests.filter(url => url.endsWith('.webp')))]).toEqual(['/maps/castgate.overview.webp']);
                } else {
                    await expect(page.locator('.leaflet-tile-loaded[src*="tile/castgate/"]').first()).toBeVisible();
                    expect(requests.some(url => url.endsWith('.overview.webp'))).toBe(false);
                }
                await page.waitForTimeout(1200);
                expect(requests.filter(url => url.endsWith('.json'))).toEqual(['/maps/castgate.json']);
                expect(requests.some(url => url.includes('Stomion'))).toBe(false);
            });
        });
    }

    test('a narrower map fits before Leaflet raises the zoom floor', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'connection', { value: { effectiveType: '3g' } });
        });
        const city = 'The-Port-City-of-Stomion';
        const tiles = [];
        page.on('request', request => {
            const path = new URL(request.url()).pathname;
            if (path.startsWith(`/tile/${city}/`)) tiles.push(path);
        });
        const waitForMap = async id => {
            await page.waitForFunction(id => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === id, id);
            await expect(page.locator('#loading-indicator')).toBeHidden();
        };
        await page.goto(`${builtBase}/index.html#main_continent-s=c`);
        await waitForMap('main_continent');
        const fairZoom = await page.evaluate(() => map.getZoom());
        expect(fairZoom).toBeLessThan(-4);

        await page.evaluate(id => {
            window.observedZoomAnimations = [];
            map.on('zoomanim', event => window.observedZoomAnimations.push(event.zoom));
            navigateToMap(id);
        }, city);
        await waitForMap(city);
        // Leaflet queues a competing zoom on the next frame even when fitBounds is synchronous.
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
        const view = await page.evaluate(() => ({
            zoom: map.getZoom(), fit: map.getBoundsZoom(L.latLngBounds(currentBounds)),
            floor: map.getMinZoom(), animations: window.observedZoomAnimations
        }));
        expect(view.animations).toEqual([]);
        expect(view.floor).toBe(-4);
        expect(view.zoom).toBeCloseTo(view.fit, 6);
        if (tiles.length) {
            expect(tiles).toHaveLength(4);
            expect(new Set(tiles).size).toBe(4);
            expect(tiles.every(path => path.startsWith(`/tile/${city}/1/`))).toBe(true);
        } else {
            await expect(page.locator(`.map-preview-layer[src*="${city}.overview.webp"]`)).toBeVisible();
        }

        await page.evaluate(() => navigateToMap('main_continent'));
        await waitForMap('main_continent');
        expect(await page.evaluate(() => map.getMinZoom())).toBeCloseTo(fairZoom, 6);
        expect(await page.evaluate(() => map.getZoom())).toBeCloseTo(fairZoom, 6);
    });

    test('a cached destination fits when selected in the same frame as a zoom', async ({ page }) => {
        await page.setViewportSize({ width: 1250, height: 850 });
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.goto(`${builtBase}/index.html#main_continent-s=c`);
        await page.waitForFunction(() => typeof currentlyLoadedMapId !== 'undefined' &&
            currentlyLoadedMapId === 'main_continent' && loadingIndicator.style.display === 'none');
        const city = 'The-Port-City-of-Stomion';
        await page.evaluate(async id => {
            await getMapDefinition(id);
            zoomMapBy(SMOOTH_ZOOM_STEP);
            navigateToMap(id);
        }, city);
        await page.waitForFunction(id => currentlyLoadedMapId === id && !map._animatingZoom &&
            loadingIndicator.style.display === 'none', city);
        expect(await page.evaluate(() => isMapAtOverview(L.latLngBounds(currentBounds).getCenter(), map.getSize()))).toBe(true);
    });

    test('map overview refits across viewport sizes and shared views retain their center and zoom', async ({ page }) => {
        const mapId = 'The-Port-City-of-Stomion';
        const openMap = async (search = '') => {
            await page.goto(`${builtBase}/index.html${search}#${mapId}-s=c`);
            await page.waitForFunction(id => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === id, mapId);
            await expect(page.locator('#loading-indicator')).toBeHidden();
        };
        const readView = () => page.evaluate(() => {
            const bounds = L.latLngBounds(currentBounds);
            const size = map.getSize();
            const { clientWidth, clientHeight } = map.getContainer();
            const topLeft = map.latLngToContainerPoint(bounds.getNorthWest());
            const bottomRight = map.latLngToContainerPoint(bounds.getSouthEast());
            const projectedCenter = map.latLngToContainerPoint(bounds.getCenter());
            return {
                size: [size.x, size.y],
                sizeMatchesElement: size.x === clientWidth && size.y === clientHeight,
                fits: topLeft.x >= -1 && topLeft.y >= -1 && bottomRight.x <= size.x + 1 && bottomRight.y <= size.y + 1,
                centered: projectedCenter.distanceTo(size.divideBy(2)) <= 2,
                zoom: map.getZoom(),
            };
        });

        await page.setViewportSize({ width: 1300, height: 900 });
        await openMap();
        await page.setViewportSize({ width: 360, height: 640 });
        await expect.poll(readView).toMatchObject({ size: [360, 640], sizeMatchesElement: true, fits: true, centered: true });
        const narrowZoom = (await readView()).zoom;
        await page.setViewportSize({ width: 1200, height: 900 });
        await expect.poll(readView).toMatchObject({ size: [1200, 900], sizeMatchesElement: true, fits: true, centered: true });
        expect((await readView()).zoom).toBeGreaterThan(narrowZoom);

        await openMap('?view=1536,2048,-5');
        await expect.poll(readView).toMatchObject({ zoom: -5, centered: true });
        await page.setViewportSize({ width: 360, height: 640 });
        await expect.poll(readView).toMatchObject({ size: [360, 640], sizeMatchesElement: true, zoom: -5, centered: true });
        await page.setViewportSize({ width: 1200, height: 900 });
        await expect.poll(readView).toMatchObject({ size: [1200, 900], sizeMatchesElement: true, zoom: -5, centered: true });
    });

    test('region hover stripes preserve clicks and clear with visibility and map changes', async ({ page }) => {
        await page.goto(`${builtBase}/index.html#main_continent-s=c`);
        await page.waitForFunction(() => typeof allMapRegions !== 'undefined' && allMapRegions.length > 1);
        await expect(page.locator('#loading-indicator')).toBeHidden();
        await page.waitForFunction(() => !map._animatingZoom && !map._panAnim?._inProgress);
        await page.evaluate(() => {
            setMapBlurbVisible(false);
            regionsVisible = true;
            filterToggleAllCheckbox.checked = true;
            filterToggleAllCheckbox.indeterminate = false;
            updateVisibleRegions();
            const region = allMapRegions[0];
            map.fitBounds(region.getBounds(), { animate: false });
        });
        // Find a real pointer target within the region in both SVG and Canvas renderers.
        const point = await page.evaluate(() => {
            const region = allMapRegions[0];
            const bounds = region.getBounds();
            const p = map.latLngToContainerPoint(bounds.getCenter());
            const box = map.getContainer().getBoundingClientRect();
            return { x: p.x + box.left, y: p.y + box.top };
        });
        await page.mouse.move(point.x, point.y);
        // Capture the transient hovered color in the same browser evaluation.
        const hoverColor = await (await page.waitForFunction(() => hoveredRegion?.options.color)).jsonValue();
        const overlay = page.locator('.leaflet-regionHover-pane path');
        await expect(overlay).toHaveAttribute('fill', 'url(#region-hover-hatch)');
        const stripe = page.locator('#region-hover-hatch rect');
        await expect(stripe).toHaveAttribute('width', '5');
        await expect(stripe).toHaveAttribute('fill-opacity', '0.3');
        expect(await stripe.getAttribute('fill')).toBe(hoverColor);
        expect(await page.locator('.leaflet-regionHover-pane').evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none');
        await page.mouse.click(point.x, point.y);
        await expect(page.locator('.leaflet-popup')).toBeVisible();
        await page.mouse.move(-50, -50);
        await page.evaluate(() => {
            map.closePopup();
            allMapRegions[1].fire('mouseover');
        });
        expect(await stripe.getAttribute('fill')).toBe(await page.evaluate(() => allMapRegions[1].options.color));
        await page.evaluate(() => { regionsVisible = false; updateVisibleRegions(); });
        await expect(overlay).toHaveCount(0);
        await page.evaluate(() => allMapRegions[0].fire('mouseover'));
        await expect(overlay).toHaveCount(0);
        await page.evaluate(() => {
            regionsVisible = true;
            updateVisibleRegions();
            allMapRegions[0].fire('mouseover');
            allMapRegions[0].fire('mouseout');
        });
        await expect(overlay).toHaveCount(0);
        await page.evaluate(() => {
            allMapRegions[0].fire('mouseover');
            map.panBy([20, 0], { animate: false });
        });
        await expect(overlay).toHaveCount(0);
        await page.evaluate(() => {
            allMapRegions[0].fire('mouseover');
            return loadMap('The-Port-City-of-Stomion', false);
        });
        await expect(overlay).toHaveCount(0);
    });

    test('group filters support independent checkbox and disclosure keyboard input', async ({ page }) => {
        await page.goto(`${builtBase}/index.html#The-Port-City-of-Stomion-s=c`);
        await page.waitForFunction(() => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === 'The-Port-City-of-Stomion');
        await expect(page.locator('#loading-indicator')).toBeHidden();
        await page.evaluate(() => { unlockAdvancedControls('test'); setMapBlurbVisible(false); });
        await page.locator('#toggle-filters-btn').click();
        const group = page.locator('.filter-group').first();
        const disclosure = group.locator('.filter-group-disclosure');
        const checkbox = group.locator('.region-group-filter');
        const children = group.locator('.nested-filter-list');
        await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
        await checkbox.focus();
        await page.keyboard.press('Space');
        await expect(checkbox).not.toBeChecked();
        await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
        await page.keyboard.press('Space');
        await expect(checkbox).toBeChecked();
        await page.keyboard.press('Tab');
        expect(await page.evaluate(() => !!document.activeElement.closest('.filter-group.closed .nested-filter-list'))).toBe(false);
        await disclosure.focus();
        await page.keyboard.press('Enter');
        await expect(disclosure).toHaveAttribute('aria-expanded', 'true');
        await expect(children).toHaveJSProperty('inert', false);
        await expect(children).toHaveAttribute('aria-hidden', 'false');
        await checkbox.focus();
        await page.keyboard.press('Tab');
        await expect(children.locator('input').first()).toBeFocused();
        await disclosure.focus();
        await page.keyboard.press('Space');
        await expect(disclosure).toHaveAttribute('aria-expanded', 'false');
        await expect(children).toHaveJSProperty('inert', true);
        await expect(children).toHaveAttribute('aria-hidden', 'true');
    });

    test('mobile panels honor reduced motion and keep generous touch targets', async ({ page }, testInfo) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.goto(`${builtBase}/index.html#The-Port-City-of-Stomion-s=c`);
        await page.waitForFunction(() => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === 'The-Port-City-of-Stomion' && isMobileLayoutActive);
        await expect(page.locator('#loading-indicator')).toBeHidden();
        await page.locator('#mobile-search-launcher-btn').click();
        for (const id of ['sidebar', 'mobile-search-card', 'mobile-tools-card']) {
            expect(await page.locator(`#${id}`).evaluate(el => getComputedStyle(el).transitionDuration)).toBe('0s');
        }
        for (const id of ['mobile-search-card-close-btn', 'search-refine-filters-btn', 'search-scope-atlas-btn']) {
            const box = await page.locator(`#${id}`).boundingBox();
            expect(box.width).toBeGreaterThanOrEqual(44);
            expect(box.height).toBeGreaterThanOrEqual(44);
        }
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);
        await page.screenshot({ path: testInfo.outputPath('mobile-search-refinements.png') });
        await page.locator('#mobile-search-card-close-btn').click();
        await page.locator('#mobile-tools-launcher-btn').click();
        const toolsClose = await page.locator('#mobile-tools-card-close-btn').boundingBox();
        expect(toolsClose.width).toBeGreaterThanOrEqual(44);
        expect(toolsClose.height).toBeGreaterThanOrEqual(44);
        await page.locator('#mobile-tools-card-close-btn').click();
        await page.evaluate(() => {
            // Isolate the target from existing city POIs at the viewport center.
            map.removeLayer(currentMarkerGroup);
            const center = map.getCenter();
            CampaignJourneys.createLayer(L, document, { name: 'Target check', stops: [{ name: 'Camp', coords: [center.lat, center.lng] }] }).addTo(map);
        });
        const pin = page.locator('.campaign-journey-pin').last();
        const hit = await pin.boundingBox();
        const artwork = await pin.locator('.journey-pin-number').boundingBox();
        expect(hit.width).toBe(44); expect(hit.height).toBe(44);
        expect(artwork.width).toBe(28); expect(artwork.height).toBe(28);
        expect(artwork.x - hit.x).toBeCloseTo(8); expect(artwork.y - hit.y).toBeCloseTo(8);
        // Click within the transparent padding, outside the numbered artwork.
        await pin.click({ position: { x: 2, y: 22 } });
        await expect(page.locator('.journey-popup')).toContainText('Camp');
    });

    test('built viewer renders tiles, searches, shares and navigates', async ({ page, browserName }) => {
        const errors = [];
        page.on('pageerror', error => errors.push(error.stack || error.message));
        await page.addInitScript(() => {
            Object.defineProperty(navigator, 'share', { configurable: true, value: undefined });
            Object.defineProperty(navigator, 'clipboard', { configurable: true, value: {
                async writeText(text) { window.__copiedArtifactShare = text; }
            } });
        });
        await page.goto(`${builtBase}/index.html#The-Port-City-of-Stomion-s=c`);
        await page.waitForFunction(() => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === 'The-Port-City-of-Stomion');
        await expect.poll(() => page.locator('img.leaflet-tile-loaded').count()).toBeGreaterThan(0);
        if (browserName === 'firefox') {
            await expect.poll(async () => {
                const state = await page.evaluate(getFirefoxRenderingState);
                return state.visibleTileCount > 0 && state.visibleTileCount === state.loadedTileCount;
            }).toBe(true);
            assertFirefoxRendering(await page.evaluate(getFirefoxRenderingState), errors);
        }
        await page.evaluate(() => { unlockAdvancedControls('test'); setMapBlurbVisible(false); });
        await page.locator('#poi-search-input').fill('Breads and Dregs');
        await expect(page.locator('#search-results-container [role="option"]').first()).toContainText('Breads and Dregs');
        await page.locator('#poi-search-input').press('Enter');
        await expect(page.locator('.leaflet-popup')).toContainText('Breads and Dregs');
        await page.keyboard.press('Escape');
        await page.locator('#share-view-btn').click();
        await page.waitForFunction(() => typeof window.__copiedArtifactShare === 'string');
        const shareUrl = new URL(await page.evaluate(() => window.__copiedArtifactShare));
        expect(shareUrl.pathname).toBe('/share/The-Port-City-of-Stomion/');
        expect(shareUrl.searchParams.get('view')).toMatch(/^-?\d/);
        const localShare = `${builtBase}${shareUrl.pathname}${shareUrl.search}`;
        const preview = await page.request.get(localShare);
        expect(preview.status()).toBe(200);
        expect(await preview.text()).toContain('og:image');
        await page.goto(localShare);
        await page.waitForFunction(() => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === 'The-Port-City-of-Stomion');
        expect(new URL(page.url()).searchParams.get('view')).toBe(shareUrl.searchParams.get('view'));
        await page.locator('#toggle-sidebar-btn').click();
        await page.locator('#map-list').getByRole('button', { name: 'Astrousia', exact: true }).click();
        await page.waitForFunction(() => currentlyLoadedMapId === 'Astrousia');
        expect(new URL(page.url()).hash).toContain('Astrousia');
        expect(errors).toEqual([]);
    });

    test('default, disabled and embedded views never request routing geometry', async ({ page }) => {
        const requests = [];
        page.on('request', request => {
            if (/\/maps\/routing\/|\/js\/(?:travel-network|city-addresses)\.js|\/css\/city-addresses\.css/.test(request.url())) {
                requests.push(request.url());
            }
        });
        for (const query of ['', '?routing=0', '?routing=1&embed=true', '?routing=1&hideUI=true']) {
            await page.goto(`${builtBase}/index.html${query}#The-Port-City-of-Stomion-s=c`);
            await page.waitForFunction(() => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === 'The-Port-City-of-Stomion');
            expect(await page.evaluate(() => ({ buildings: currentMapData.buildings, nodes: currentMapData.travelNodes,
                travel: [...(currentMapData.roads || []), ...(currentMapData.lines || [])].filter(line => line.travelMode).length,
                planner: travelPlanner === null }))).toEqual({ buildings: undefined, nodes: undefined, travel: 0, planner: true });
            await expect(page.locator('#directions-btn')).toBeHidden();
        }
        expect(requests).toEqual([]);
    });

    for (const mobile of [false, true]) {
        test(`address suggestions close during pointer activation without moving submit (${mobile ? 'mobile' : 'desktop'})`, async ({ page }, testInfo) => {
            await page.setViewportSize(mobile ? { width: 390, height: 844 } : { width: 1440, height: 1000 });
            await page.goto(`${builtBase}/index.html?routing=1#The-Port-City-of-Stomion-s=c`);
            await page.waitForFunction(() => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === 'The-Port-City-of-Stomion');
            const authored = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../maps/The-Port-City-of-Stomion.json'), 'utf8'));
            const from = authored.buildings.find(building => building.aliases?.includes('TBD (The Best Drink)'));
            const to = authored.buildings.find(building => building.aliases?.includes("Governor's Castle"));
            await page.evaluate(() => { unlockAdvancedControls('test'); setMapBlurbVisible(false); });
            await page.locator('#directions-btn').click();
            // Selecting a real suggestion must remain usable in the mobile sheet.
            await page.locator('#travel-from').fill('TBD');
            await page.locator('#travel-from-suggestions [role="option"]').filter({ hasText: from.address }).click();
            await expect(page.locator('#travel-from')).toHaveValue(from.address);
            const destination = page.locator('#travel-to');
            await destination.fill('1');
            for (let index = 0; index < 12; index++) await destination.press('ArrowDown');
            const listScroll = await page.locator('#travel-to-suggestions').evaluate(list => {
                const selected = list.querySelector('[aria-selected="true"]');
                const bounds = list.getBoundingClientRect(), option = selected.getBoundingClientRect();
                return { scrollTop: list.scrollTop, visible: option.top >= bounds.top && option.bottom <= bounds.bottom };
            });
            expect(listScroll.scrollTop).toBeGreaterThan(0);
            expect(listScroll.visible).toBe(true);
            await expect(page.locator('#travel-to-suggestions [aria-selected="true"]')).toBeInViewport();
            await page.screenshot({ path: testInfo.outputPath('address-keyboard-suggestions.png') });
            await destination.fill(to.address);
            await expect(page.locator('#travel-from-suggestions')).toBeHidden();
            await expect(page.locator('#travel-to-suggestions')).toBeVisible();
            const submit = page.getByRole('button', { name: 'Find route', exact: true });
            await submit.scrollIntoViewIfNeeded();
            const before = await submit.boundingBox();
            await page.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
            await page.mouse.down();
            // Wait for the real delayed blur handler between pointer down/up.
            await expect(page.locator('#travel-to-suggestions')).toBeHidden();
            const after = await submit.boundingBox();
            expect(after.y).toBeCloseTo(before.y, 1);
            await page.mouse.up();
            await expect(page.locator('.travel-total')).toBeVisible();
        });
    }

    test('enabled built city restores authored geometry and produces equivalent address directions', async ({ page }) => {
        const requests = [];
        page.on('request', request => { if (request.url().includes('/maps/routing/')) requests.push(request.url()); });
        await page.goto(`${builtBase}/index.html?routing=1#The-Port-City-of-Stomion-s=c`);
        await page.waitForFunction(() => typeof currentlyLoadedMapId !== 'undefined' && currentlyLoadedMapId === 'The-Port-City-of-Stomion');
        const authored = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '../maps/The-Port-City-of-Stomion.json'), 'utf8'));
        const hydrated = await page.evaluate(() => ({ buildings: currentMapData.buildings, travelNodes: currentMapData.travelNodes,
            lines: currentMapData.lines, roads: currentMapData.roads, pointsOfInterest: currentMapData.pointsOfInterest }));
        for (const key of ['buildings', 'travelNodes', 'lines', 'roads', 'pointsOfInterest']) expect(hydrated[key]).toEqual(authored[key]);
        expect(requests).toHaveLength(1);
        const T = require('../js/travel-network.js');
        const from = authored.buildings.find(building => building.aliases?.includes('TBD (The Best Drink)'));
        const to = authored.buildings.find(building => building.aliases?.includes("Governor's Castle"));
        const expected = T.route(T.build(authored), from.address, to.address, { allowedModes: ['road', 'trail', 'ferry'] });
        expect(expected).toBeTruthy();
        await page.evaluate(() => { unlockAdvancedControls('test'); setMapBlurbVisible(false); });
        await page.locator('#directions-btn').click();
        await page.locator('#travel-from').fill(from.address);
        await page.locator('#travel-to').fill(to.address);
        await page.getByRole('button', { name: 'Find route', exact: true }).click();
        await expect(page.locator('.travel-total')).toHaveAttribute('data-hours', String(expected.hours));
        await expect.poll(() => page.evaluate(() => {
            let count = 0;
            map.eachLayer(layer => { if (layer.options?.className === 'travel-result-line') count++; });
            return count;
        })).toBe(expected.legs.length);
    });

    test('turning measurement off in mobile Tools returns keyboard focus to its launcher', async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await page.goto(`${builtBase}/index.html#The-Port-City-of-Stomion-s=c`);
        const tools = page.locator('#mobile-tools-launcher-btn');
        const measure = page.locator('#mobile-measure-btn');
        await tools.click();
        await measure.press('Enter');
        await expect(page.locator('#measurement-controls')).toBeVisible();
        await tools.click();
        await measure.press('Enter');
        await expect(page.locator('#measurement-controls')).toBeHidden();
        await expect(tools).toBeFocused();
    });

    test('failed optional geometry shows Retry and succeeds without a partial planner', async ({ page }) => {
        let requests = 0;
        await page.route('**/maps/routing/Fair-Content.json*', route => {
            requests++;
            return requests === 1 ? route.fulfill({ status: 503, body: 'Unavailable' }) : route.continue();
        });
        await page.goto(`${builtBase}/index.html?routing=1#main_continent-s=c`);
        await expect(page.locator('#loading-retry-btn')).toBeVisible();
        expect(await page.evaluate(() => currentMapData === null && travelPlanner === null)).toBe(true);
        await page.locator('#loading-retry-btn').click();
        await page.waitForFunction(() => currentlyLoadedMapId === 'main_continent' && currentMapData?.travelNodes?.length > 0);
        expect(requests).toBe(2);
        expect(await page.evaluate(() => travelPlanner !== null)).toBe(true);
    });

    test('late routing response cannot replace the newly selected map', async ({ page }) => {
        let release;
        const gate = new Promise(resolve => { release = resolve; });
        let sawRouting;
        const started = new Promise(resolve => { sawRouting = resolve; });
        await page.route('**/maps/routing/Fair-Content.json*', async route => {
            sawRouting();
            await gate;
            await route.continue();
        });
        await page.goto(`${builtBase}/index.html?routing=1#main_continent-s=c`);
        await started;
        await page.evaluate(() => loadMap('Astrousia'));
        await page.waitForFunction(() => currentlyLoadedMapId === 'Astrousia');
        release();
        await page.waitForFunction(() => mapDefinitionCache.has('main_continent'));
        expect(await page.evaluate(() => ({ loaded: currentlyLoadedMapId, data: currentMapData.id }))).toEqual({ loaded: 'Astrousia', data: 'Astrousia' });
    });
});
