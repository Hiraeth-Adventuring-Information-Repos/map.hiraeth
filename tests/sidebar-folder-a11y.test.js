const assert = require('node:assert/strict');
const fs = require('node:fs');
const { JSDOM } = require('jsdom');

const appSource = fs.readFileSync('js/app.js', 'utf8');
const start = appSource.indexOf('function syncFolderExpandedAria(');
const end = appSource.indexOf('// populateSidebar is now called', start);
const { document } = new JSDOM().window;
const openedMaps = [];
const navigateToMap = (id) => openedMaps.push(id);
const isRenderableMapEntry = (item) => Boolean(item.id);
const isMobileLayoutActive = false;
const unlockAdvancedControls = () => {};
const refreshLucideIcons = () => {};
const createItem = eval(appSource.slice(start, end) + '\ncreateSidebarListItem');

const fair = createItem({
    id: 'fair',
    type: 'folder',
    name: 'Fair',
    children: [{ id: 'icebeach', name: 'IceBeach' }]
});
const toggle = fair.querySelector('.folder-toggle-btn');
const map = fair.querySelector('.folder-main-action');
const children = fair.querySelector('.nested-list');

assert.equal(toggle.getAttribute('aria-label'), 'Expand Fair');
assert.equal(toggle.getAttribute('aria-expanded'), 'false');
assert.equal(children.hidden, true);
assert.equal(map.hasAttribute('aria-expanded'), false);

toggle.click();
assert.equal(toggle.getAttribute('aria-label'), 'Collapse Fair');
assert.equal(toggle.getAttribute('aria-expanded'), 'true');
assert.equal(children.hidden, false);
assert.deepEqual(openedMaps, []);

toggle.click();
map.click();
assert.equal(children.hidden, false);
assert.deepEqual(openedMaps, ['fair']);
assert.equal(children.querySelector('li > div > button').tagName, 'BUTTON');

const archive = createItem({
    type: 'folder',
    name: 'Development & Archive Maps',
    children: [{ id: 'oldlin', name: 'Oldlin' }]
});
assert.equal(archive.querySelectorAll(':scope > div > button').length, 1);
const archiveButton = archive.querySelector('.folder-main-action');
archiveButton.click();
assert.equal(archiveButton.getAttribute('aria-expanded'), 'true');
assert.equal(archive.querySelector('.nested-list').hidden, false);
