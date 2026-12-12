const assert = require('node:assert/strict');
const fs = require('node:fs');

const appSource = fs.readFileSync('js/app.js', 'utf8');
const funcStart = appSource.indexOf('function updateMeasurementTooltips() {');
const funcEnd = appSource.indexOf('function finalizeMultiPointMeasure(');

if (funcStart === -1 || funcEnd === -1 || funcEnd <= funcStart) {
    throw new Error('Could not locate updateMeasurementTooltips in js/app.js');
}

const funcSource = appSource.slice(funcStart, funcEnd);

const vm = require('node:vm');
const pace = {};
const context = {
    isMeasuringMultiPoint: true, isMobileLayoutActive: true, currentlyLoadedMapId: 'fair',
    measureSegment: {}, measureTotal: {}, measurementHint: {},
    measurePace: { querySelector: () => pace },
    map: { distance: (a, b) => b - a },
    getMapRuntimeData: () => ({ scalePixels: 10, scaleKilometers: 2 }),
    cachedMultiPointPixelDistance: 150, multiPointPath: []
};
vm.runInNewContext(funcSource, context);
const render = context.updateMeasurementTooltips;
render();
assert.equal(context.measureTotal.textContent, '');
assert.match(context.measurementHint.textContent, /Tap the first/);
context.multiPointPath = [0, 100, 150];
render();
assert.equal(context.measureTotal.textContent, 'Total ≈ 30.0 km');
assert.equal(context.measureSegment.textContent, 'Segment · 10.0 km');
assert.match(pace.textContent, /39 km\/day/);
assert.equal(context.measurePace.hidden, false);
context.getMapRuntimeData = () => ({});
render();
assert.equal(context.measureTotal.textContent, 'Total ≈ 150 px (scale unknown)');
assert.equal(context.measurePace.hidden, true);
context.multiPointPath = [0];
render();
assert.equal(context.measureSegment.textContent, '');
assert.equal(context.measureTotal.textContent, '');
