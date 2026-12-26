const test = require('node:test');
const assert = require('node:assert/strict');
const { fetchRegionGeometry } = require('../js/shared-utils');

test('boundary downloads coalesce, reject reordered data atomically and preserve island rings on retry', async t => {
    const regions = ['a', 'b'].map(id => ({ id, coordinateCount: 3 }));
    const map = { id: 'islands', regions, regionGeometryUrl: 'maps/geometry/islands.json' };
    const first = regions[0];
    const coordinates = [[0, 0], [0, 1.123456789], [1, 0]];
    const additionalRings = [[[2, 2], [2, 3], [3, 3]]];
    const data = [{ id: 'a', coordinates, additionalRings }, { id: 'b', coordinates }];
    let response = data.slice().reverse();
    const fetch = t.mock.method(globalThis, 'fetch', async () => ({
        ok: true, json: async () => ({ mapId: 'islands', regions: response })
    }));
    const pending = fetchRegionGeometry(map);
    assert.equal(fetchRegionGeometry(map), pending);
    await assert.rejects(pending, /Unexpected boundary data/);
    assert.equal(first.coordinates, undefined);
    response = data;
    await fetchRegionGeometry(map);
    assert.equal(fetch.mock.callCount(), 2);
    assert.equal(map.regions[0], first);
    assert.deepEqual(first, { id: 'a', coordinates, additionalRings });
    assert.equal(map.regionGeometryUrl, undefined);
});
