const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

test('starfield stays static during loading, interaction and reduced motion and stops in the gallery', () => {
    const classes = new Set(['bootstrap-map-preview-loading']);
    const root = { getAttribute: () => 'dark', classList: classes };
    classes.contains = key => classes.has(key);
    const motion = { matches: false, addEventListener() {} };
    let timer, frame, observer, draws = 0, reads = 0;
    const context = {
        clearRect() {}, setTransform() {}, beginPath() {}, arc() {}, fill() { draws++; }
    };
    const canvas = { style: {}, getContext: () => context };
    const container = { getBoundingClientRect() { reads++; return { width: 800, height: 600 }; } };
    vm.runInNewContext(fs.readFileSync('js/starfield.js', 'utf8'), {
        document: { getElementById: id => id === 'star-canvas' ? canvas : container,
            documentElement: root, body: root, addEventListener() {} },
        window: { matchMedia: () => motion, addEventListener() {} },
        performance: { now: () => 0 },
        MutationObserver: class { constructor(fn) { observer = fn; } observe() {} },
        setTimeout(fn, ms) { assert.equal(ms, 100); timer = fn; return 1; },
        clearTimeout() { timer = null; },
        requestAnimationFrame(fn) { frame = fn; return 2; },
        cancelAnimationFrame() { frame = null; }
    });
    assert.equal(draws, 450);
    assert.ok(!timer);
    classes.clear();
    observer();
    timer();
    frame(110);
    assert.equal(draws, 900);
    classes.add('map-interacting');
    observer();
    assert.ok(!timer);
    classes.clear();
    observer();
    timer();
    classes.add('map-chooser-open');
    observer();
    assert.equal(frame, null);
    assert.equal(reads, 1);
    classes.clear();
    motion.matches = true;
    observer();
    assert.equal(draws, 1350);
    assert.ok(!timer);
});
