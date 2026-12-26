// Lightweight canvas starfield for Firefox (and others) to replace heavy CSS box-shadows.
(function initStarfield() {
    const canvas = document.getElementById('star-canvas');
    const container = document.getElementById('star-field');
    if (!canvas || !container) return;

    const root = document.documentElement;
    const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const config = window.AppConfig || null;
    const getConfigValue = (path, fallbackValue) => config ? config.get(path, fallbackValue) : fallbackValue;
    if (getConfigValue('features.stars', true) === false) {
        canvas.getContext('2d', { alpha: true })?.clearRect(0, 0, canvas.width, canvas.height);
        return;
    }

    const lowQualityMode = getConfigValue('performance.lowQualityMode', false) === true;
    const STAR_COUNT = lowQualityMode
        ? Math.max(0, Math.round(Number(getConfigValue('performance.starCount', 450)) * 0.45))
        : Math.max(0, Math.round(Number(getConfigValue('performance.starCount', 450))));
    const FPS = lowQualityMode
        ? Math.max(1, Math.round(Number(getConfigValue('performance.starFps', 10)) * 0.5))
        : Math.max(1, Math.round(Number(getConfigValue('performance.starFps', 10))));
    const stars = [];
    let width = 0;
    let height = 0;
    let dpr = Math.max(1, Math.round(window.devicePixelRatio || 1));
    let lastFrame = 0;
    let running = false;
    let animationFrameId = null;
    let canvasIsClear = true;

    const ctx = canvas.getContext('2d', { alpha: true });

    function randomBetween(min, max) {
        return min + Math.random() * (max - min);
    }

    function createStars() {
        stars.length = 0;
        for (let i = 0; i < STAR_COUNT; i++) {
            stars.push({
                x: Math.random(), // Normalized positions to allow responsive resize
                y: Math.random(),
                radius: randomBetween(0.6, 1.8),
                twinkleSpeed: randomBetween(0.25, 0.85),
                phase: Math.random() * Math.PI * 2
            });
        }
    }

    function resize() {
        const rect = container.getBoundingClientRect();
        const nextWidth = Math.max(1, Math.round(rect.width));
        const nextHeight = Math.max(1, Math.round(rect.height));
        const nextDpr = Math.max(1, Math.round(window.devicePixelRatio || 1));

        if (nextWidth === width && nextHeight === height && nextDpr === dpr) {
            return false;
        }

        width = nextWidth;
        height = nextHeight;
        dpr = nextDpr;

        canvas.width = width * dpr;
        canvas.height = height * dpr;
        canvas.style.width = `${width}px`;
        canvas.style.height = `${height}px`;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        canvasIsClear = true;

        return true;
    }

    function syncCanvasToContainer(now = performance.now()) {
        if (shouldRender()) {
            if (resize()) renderFrame(now);
        } else {
            clearCanvas();
        }
    }

    function shouldRender() {
        const theme = root.getAttribute('data-theme') || '';
        if (theme !== 'dark') return false;
        if (document.hidden || document.body.classList.contains('map-chooser-open')) return false;
        return true;
    }

    function renderFrame(now) {
        if (!width || !height) return;

        ctx.clearRect(0, 0, width, height);

        const baseAlpha = 0.35;
        const maxAlpha = 0.7;
        const reduced = prefersReducedMotion.matches;

        for (const star of stars) {
            const alpha = reduced
                ? 0.55
                : baseAlpha + (maxAlpha - baseAlpha) * (0.5 + 0.5 * Math.sin(now * 0.001 * star.twinkleSpeed + star.phase));
            ctx.globalAlpha = alpha;
            ctx.beginPath();
            ctx.arc(star.x * width, star.y * height, star.radius, 0, Math.PI * 2);
            ctx.fillStyle = '#ffffff';
            ctx.fill();
        }

        canvasIsClear = false;
    }

    function clearCanvas() {
        if (canvasIsClear) return;
        ctx.clearRect(0, 0, width, height);
        canvasIsClear = true;
    }

    let frameTimer = null;
    function cancelAnimationLoop() {
        clearTimeout(frameTimer);
        frameTimer = null;
        if (animationFrameId === null) return;
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
    }

    function paused() {
        return prefersReducedMotion.matches || root.classList.contains('map-interacting') ||
            root.classList.contains('bootstrap-map-preview-loading');
    }

    function scheduleAnimationLoop() {
        if (!running || !shouldRender() || paused() || animationFrameId !== null || frameTimer !== null) return;
        // The twinkle changes slowly. Wake for the next sample instead of polling every frame.
        frameTimer = setTimeout(() => {
            frameTimer = null;
            animationFrameId = requestAnimationFrame(loop);
        }, 1000 / FPS);
    }

    function loop(now) {
        animationFrameId = null;
        if (!running || !shouldRender() || paused()) return;
        renderFrame(now);
        scheduleAnimationLoop();
    }

    function syncAnimationState(now = performance.now()) {
        if (!running) return;
        if (!shouldRender()) {
            cancelAnimationLoop();
            clearCanvas();
            return;
        }
        if (paused()) cancelAnimationLoop();
        if (canvasIsClear) resize();
        if (canvasIsClear) renderFrame(now);
        scheduleAnimationLoop();
    }

    function start() {
        createStars();
        running = true;
        lastFrame = performance.now();
        syncAnimationState(lastFrame);
    }

    function restart() {
        running = false;
        cancelAnimationLoop();
        clearCanvas();
        start();
    }

    const debouncedResize = (() => {
        let timeout;
        return () => {
            clearTimeout(timeout);
            timeout = setTimeout(() => {
                syncCanvasToContainer();
            }, 120);
        };
    })();

    window.addEventListener('resize', debouncedResize);
    prefersReducedMotion.addEventListener('change', restart);
    document.addEventListener('visibilitychange', () => {
        lastFrame = performance.now();
        syncAnimationState(lastFrame);
    });

    if (typeof ResizeObserver === 'function') {
        const layoutObserver = new ResizeObserver(() => {
            syncCanvasToContainer();
        });
        layoutObserver.observe(container);
    }

    const themeObserver = new MutationObserver(() => {
        syncAnimationState();
    });
    themeObserver.observe(root, { attributes: true, attributeFilter: ['data-theme', 'class'] });
    themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class'] });

    start();
})();
