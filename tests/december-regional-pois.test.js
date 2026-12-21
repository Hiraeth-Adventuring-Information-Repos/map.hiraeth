const test = require('node:test');
const assert = require('node:assert/strict');
const world = require('../maps/Experimental-December-2026.json');

test('December covers the regional charts without duplicating shared places', () => {
    const nodes = new Set(world.travelNodes.map(node => node.id));
    const positions = new Set();
    const decemberNames = new Map([
        ['Fractured Point', 'The Fractured Point'],
        ['Little Rock Mentle Asylam', 'Little Rock Mental Asylum']
    ]);
    for (const source of ['IceBeach', 'southern-thalassia', 'Cursed-Old-Lin']) {
        for (const place of require('../maps/' + source + '.json').pointsOfInterest) {
            const name = decemberNames.get(place.name) ?? place.name;
            const matches = world.pointsOfInterest.filter(p => p.name === name);
            if (source === 'Cursed-Old-Lin' && place.type === 'Unknown') {
                assert.equal(matches.length, 0, name);
                continue;
            }
            assert.equal(matches.length, 1, name);
            const [p] = matches;
            const [y, x] = p.coords;
            assert.ok(x >= 0 && x <= world.width && y >= 0 && y <= world.height, name);
            assert.ok(!positions.has(String(p.coords)), name);
            positions.add(String(p.coords));
            if (p.travelNodeId) assert.ok(nodes.has(p.travelNodeId), name);
        }
    }
});
