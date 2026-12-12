const assert = require('node:assert/strict');
const fs = require('node:fs');

const styleSource = fs.readFileSync('css/style.css', 'utf8');

assert.match(styleSource, /#sidebar \{[\s\S]*width: var\(--atlas-sidebar-width\);[\s\S]*padding: 14px 12px;[\s\S]*gap: 12px;/m);
assert.match(styleSource, /\.atlas-sidebar-header \{[\s\S]*min-height: 50px;[\s\S]*padding: 2px 2px 10px;/m);
assert.match(styleSource, /\.atlas-header-action \{[\s\S]*width: 34px;[\s\S]*height: 34px;[\s\S]*border-radius: 6px;/m);
assert.match(styleSource, /\.folder-toggle-btn,\s*\.sidebar-disclosure-space \{[^}]*flex: 0 0 30px;/);
assert.match(styleSource, /\.folder-toggle-btn,\s*\.folder-main-action \{[^}]*min-height: 38px;/);
assert.match(styleSource, /\.folder-main-action-label \{[^}]*overflow-wrap: break-word;/);
assert.match(styleSource, /\.nested-list \{[^}]*padding: 2px 0 2px 5px;[^}]*margin: 2px 0 6px 10px;/);

assert.match(styleSource, /html\.mobile-layout-v2\.is-mobile-layout #sidebar \{[\s\S]*z-index: 1431 !important;[\s\S]*padding: 13px !important;/m);
assert.match(styleSource, /html\.mobile-layout-v2\.is-mobile-layout #map-list \{[\s\S]*overflow-y: auto !important;/m);
assert.match(styleSource, /#map-list \.folder-toggle-btn,\s*#map-list \.folder-main-action \{[^}]*min-height: 44px;/);

console.log('desktop sidebar spacing regression checks passed');
