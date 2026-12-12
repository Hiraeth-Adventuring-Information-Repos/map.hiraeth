const assert = require('node:assert/strict');
const fs = require('node:fs');

const indexSource = fs.readFileSync('index.html', 'utf8');
const appSource = fs.readFileSync('js/app.js', 'utf8');
assert.doesNotMatch(indexSource, /id="wip-popup"/);
const info = appSource.slice(appSource.indexOf('function renderMapBlurbContent('), appSource.indexOf('function syncMobileMapMeta('));
assert.match(info, /getConfigValue\('copy.wipNotice'/);
assert.match(info, /getFeatureFlag\('wipNotice'/);
assert.match(fs.readFileSync('js/app-config.js', 'utf8'), /Some markers, names, and boundaries may be inaccurate/);
assert.match(info, /map-blurb-help-action/);
