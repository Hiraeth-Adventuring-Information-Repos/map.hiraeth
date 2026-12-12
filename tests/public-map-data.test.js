const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { assertPublicMapData } = require('../scripts/public_map_data.js');
const { generateAtlasIndex } = require('../scripts/generate_atlas_index.js');

test('public map snapshots contain only publishable records', () => {
    for (const source of ['tests/fixtures/active-map-inline-snapshot.json', 'design/data-correction/before/castgate.json']) {
        assertPublicMapData(JSON.parse(fs.readFileSync(source, 'utf8')), source);
    }
});

test('default and explicit public records remain intact', () => {
    const document = { pointsOfInterest: [{}, { visibility: '' }, { visibility: 'Public' }] };
    const before = JSON.stringify(document);
    assertPublicMapData(document, 'fixture');
    assert.equal(JSON.stringify(document), before);
});

for (const [label, payload, expected] of [
    ['nested encounter', { encounterTables: [{ entries: [{ visibility: ' gM ' }] }] }, /Non-public visibility/],
    ['linked point', { pointsOfInterest: [{ linkedMapId: 'other', visibility: 'gm' }] }, /Non-public visibility/],
    ['detail section', { pointsOfInterest: [{ detailSections: [{ heading: 'Example — GM Information' }] }] }, /GM-only text/],
    ['map overview', { gmOverview: 'Unmarked content' }, /GM-only fields/],
    ['point notes', { pointsOfInterest: [{ gmNotes: 'Unmarked content' }] }, /GM-only fields/],
    ['routing record', { roads: [{ visibility: 'private' }] }, /Non-public visibility/]
]) {
    for (const inline of [true, false]) {
        test(`atlas rejects ${inline ? 'inline' : 'file-backed'} ${label} before writing`, t => {
            const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'public-atlas-'));
            t.after(() => fs.rmSync(repoRoot, { recursive: true, force: true }));
            const maps = path.join(repoRoot, 'maps');
            fs.mkdirSync(maps);
            const map = { id: 'sample', name: 'Sample', width: 100, height: 100, imageUrl: 'maps/sample.webp', ...payload };
            const manifest = inline ? [map] : [{ id: map.id, name: map.name, dataUrl: 'maps/sample.json' }];
            if (!inline) fs.writeFileSync(path.join(maps, 'sample.json'), JSON.stringify(map));
            fs.writeFileSync(path.join(maps, 'maps.json'), JSON.stringify(manifest));
            assert.throws(() => generateAtlasIndex({ repoRoot }), expected);
            assert.equal(fs.existsSync(path.join(maps, 'atlas-index.json')), false);
            assert.equal(fs.existsSync(path.join(maps, 'generated/sample.json')), false);
        });
    }
}
