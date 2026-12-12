#!/usr/bin/env node

const fs = require('node:fs');
const path = require('node:path');
const { assertPublicMapData } = require('./public_map_data.js');
const { buildManifestTreeFromDocument, collectManifestHierarchy, assertManifestCoverage } = require('./manifest_hierarchy.js');

const defaultTileSize = 256;
const generatedTileMinImageSize = 2048;
const generatedTileMaxLevelSpan = 4;

function cloneJson(value) {
    return JSON.parse(JSON.stringify(value));
}

function stripHtml(value) {
    return String(value || '')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
}

function getPrimitivePropertyText(properties) {
    if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return '';
    return Object.entries(properties)
        .filter(([, value]) => value !== null && value !== undefined && typeof value !== 'object')
        .map(([key, value]) => `${key} ${String(value)}`)
        .join(' ');
}

function getDetailSectionText(sections) {
    if (!Array.isArray(sections)) return '';
    return sections
        .map((section) => {
            if (!section || typeof section !== 'object' || Array.isArray(section)) return '';
            return `${section.heading || ''} ${section.body || ''}`;
        })
        .join(' ');
}

function getTagText(tags) {
    return Array.isArray(tags) ? tags.join(' ') : '';
}

function buildFeatureSearchText(feature) {
    return stripHtml([
        getDetailSectionText(feature?.detailSections),
        getTagText(feature?.tags),
        getPrimitivePropertyText(feature?.properties)
    ].join(' '));
}

function hasInlinePayload(item) {
    return Boolean(
        item &&
        (
            item.blurb ||
            item.filterGroups ||
            item.gmNotes ||
            item.gmOverview ||
            (Array.isArray(item.pointsOfInterest) && item.pointsOfInterest.length) ||
            (Array.isArray(item.points) && item.points.length) ||
            (Array.isArray(item.regions) && item.regions.length) ||
            (Array.isArray(item.roads) && item.roads.length) ||
            (Array.isArray(item.lines) && item.lines.length) ||
            (Array.isArray(item.encounterTables) && item.encounterTables.length)
        )
    );
}

function hasInlineChildObjects(item) {
    return Boolean(
        item &&
        Array.isArray(item.children) &&
        item.children.some((child) => child && typeof child === 'object')
    );
}

function buildGeneratorContext(repoRoot) {
    const mapsDir = path.join(repoRoot, 'maps');
    return {
        repoRoot,
        mapsDir,
        generatedDir: path.join(mapsDir, 'generated'),
        sourceIndexPath: path.join(mapsDir, 'maps.json'),
        atlasIndexPath: path.join(mapsDir, 'atlas-index.json'),
        writtenGeneratedFiles: new Set(),
        searchEntries: [],
        seenSearchKeys: new Set()
    };
}

function readJsonFile(fullPath) {
    const document = JSON.parse(fs.readFileSync(fullPath, 'utf8'));
    assertPublicMapData(document, fullPath);
    return document;
}

function readJsonFileIfExists(fullPath) {
    if (!fs.existsSync(fullPath)) return null;
    try {
        return readJsonFile(fullPath);
    } catch (error) {
        return null;
    }
}

function getAtlasComparablePayload(atlasIndex) {
    if (!atlasIndex || typeof atlasIndex !== 'object' || Array.isArray(atlasIndex)) {
        return null;
    }
    return {
        tree: atlasIndex.tree,
        searchIndex: atlasIndex.searchIndex
    };
}

function stringifyJson(value) {
    return `${JSON.stringify(value, null, 2)}\n`;
}

function isExternalUrl(value) {
    return /^https?:\/\//i.test(String(value || ''));
}

function normalizePublicAssetPath(assetPath) {
    const rawPath = String(assetPath || '').trim();
    if (!rawPath || isExternalUrl(rawPath) || rawPath.startsWith('#') || rawPath.startsWith('mailto:')) {
        return '';
    }

    const withoutHash = rawPath.split('#')[0];
    const withoutQuery = withoutHash.split('?')[0];
    if (!withoutQuery || path.isAbsolute(withoutQuery)) return '';

    const normalized = path.posix.normalize(withoutQuery);
    if (!normalized || normalized.startsWith('../') || normalized === '..' || path.isAbsolute(normalized)) {
        return '';
    }
    return normalized;
}

function canUseGeneratedTilePath(mapId) {
    return /^[A-Za-z0-9._-]+$/.test(String(mapId || '').trim());
}

function buildGeneratedTileSource(context, mapItem) {
    if (!mapItem || Object.prototype.hasOwnProperty.call(mapItem, 'tileSource')) return null;
    const mapId = String(mapItem.id || '').trim();
    if (!mapId || !canUseGeneratedTilePath(mapId)) return null;

    const width = Number(mapItem.width);
    const height = Number(mapItem.height);
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) return null;
    const maxDimension = Math.max(width, height);
    if (maxDimension < generatedTileMinImageSize) return null;

    const imagePath = normalizePublicAssetPath(mapItem.imageUrl);
    if (!imagePath || !fs.existsSync(path.join(context.repoRoot, imagePath))) return null;

    const maxZoom = Math.max(0, Math.ceil(Math.log2(maxDimension / defaultTileSize)));
    const minZoom = Math.max(0, maxZoom - generatedTileMaxLevelSpan);
    return {
        type: 'xyz',
        urlTemplate: `tile/${mapId}/{z}/{x}/{y}.webp`,
        tileSize: defaultTileSize,
        minZoom,
        maxZoom,
        leafletNativeZoom: 0,
        zoomOffset: maxZoom
    };
}

function getGeneratedAtForNextAtlas(atlasIndexPath, nextComparablePayload) {
    const previousAtlas = readJsonFileIfExists(atlasIndexPath);
    const previousComparablePayload = getAtlasComparablePayload(previousAtlas);
    if (
        previousAtlas &&
        previousAtlas.generatedAt &&
        JSON.stringify(previousComparablePayload) === JSON.stringify(nextComparablePayload)
    ) {
        return previousAtlas.generatedAt;
    }
    return new Date().toISOString();
}

function addSearchEntry(context, entry) {
    const key = `${entry.kind}:${entry.mapId}:${entry.itemId || entry.name}`;
    if (context.seenSearchKeys.has(key)) return;
    context.seenSearchKeys.add(key);
    context.searchEntries.push(entry);
}

function buildSearchEntriesForMap(context, item, ancestors) {
    const width = Number(item.width);
    const height = Number(item.height);
    if (item.status === 'coming-soon' || !String(item.id || '').trim() || !item.name ||
        !Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0 ||
        !String(item.imageUrl || '').trim()) return;

    addSearchEntry(context, {
        kind: 'map',
        id: `map:${item.id}`,
        mapId: item.id,
        mapName: item.name,
        name: item.name,
        mapPath: [...ancestors, item.name].join(' › '),
        summary: stripHtml(item.selectorDescription || item.summary || item.description || item.blurb || ''),
        description: stripHtml(item.description || ''),
        typeLabel: 'Map',
        visibility: String(item.visibility || 'public').toLowerCase()
    });

    const points = Array.isArray(item.pointsOfInterest) ? item.pointsOfInterest :
        (Array.isArray(item.points) ? item.points : []);
    points.forEach((point, index) => {
        if (!point || !point.name) return;
        const searchText = buildFeatureSearchText(point);
        const searchEntry = {
            kind: 'poi',
            id: `poi:${item.id}:${point.id || index}`,
            itemId: point.id || point.name,
            mapId: item.id,
            mapName: item.name,
            name: point.name,
            summary: stripHtml(point.summary || ''),
            description: stripHtml(point.description || ''),
            typeLabel: point.type || 'POI',
            visibility: String(point.visibility || 'public').toLowerCase()
        };
        if (searchText) searchEntry.searchText = searchText;
        addSearchEntry(context, searchEntry);
    });

    const regions = Array.isArray(item.regions) ? item.regions : [];
    regions.forEach((region, index) => {
        if (!region || !region.name) return;
        addSearchEntry(context, {
            kind: 'region',
            id: `region:${item.id}:${region.id || index}`,
            itemId: region.id || region.name,
            mapId: item.id,
            mapName: item.name,
            name: region.name,
            summary: stripHtml(region.summary || ''),
            description: stripHtml(region.description || ''),
            typeLabel: region.value || region.type || 'Region',
            visibility: String(region.visibility || 'public').toLowerCase()
        });
    });

    const lines = [
        ...(Array.isArray(item.roads) ? item.roads : []),
        ...(Array.isArray(item.lines) ? item.lines : [])
    ];
    lines.forEach((line, index) => {
        // Travel fragments belong to the directions graph. They have no
        // ordinary feature layer to focus and would repeat one street many times.
        if (line?.travelMode) return;
        const lineName = line && (line.name || line.type);
        if (!lineName) return;
        addSearchEntry(context, {
            kind: 'line',
            id: `line:${item.id}:${line.id || index}`,
            itemId: line.id || lineName,
            mapId: item.id,
            mapName: item.name,
            name: lineName,
            summary: stripHtml(line.summary || ''),
            description: stripHtml(line.description || ''),
            typeLabel: line.type || 'Line',
            visibility: String(line.visibility || 'public').toLowerCase()
        });
    });

}

function writeGeneratedMapData(context, item, force = false) {
    if (!item || !item.id || (!force && !hasInlinePayload(item))) return '';
    const relativeUrl = `maps/generated/${item.id}.json`;
    const absolutePath = path.join(context.repoRoot, relativeUrl);
    if (!context.writtenGeneratedFiles.has(absolutePath)) {
        fs.mkdirSync(path.dirname(absolutePath), { recursive: true });
        fs.writeFileSync(absolutePath, `${JSON.stringify(item, null, 2)}\n`);
        context.writtenGeneratedFiles.add(absolutePath);
    }
    return relativeUrl;
}

function mergeMapDefinitions(indexItem, sourceItem) {
    const merged = cloneJson(sourceItem);
    const overlayKeys = [
        'type',
        'id',
        'name',
        'status',
        'width',
        'height',
        'imageUrl',
        'mobileImageUrl',
        'imageUrlMobile',
        'smallImageUrl',
        'imageUrlSmall',
        'imageVariants',
        'tileSource',
        'latLonBounds',
        'scalePixels',
        'scaleKilometers',
        'scaleUnitName',
        'backgroundColor',
        'atmosphere',
        'visibility',
        'group',
        'category',
        'blurb',
        'selectorDescription',
        'summary',
        'description',
        'updatedAt',
        'lastEdited',
        'modifiedAt',
        'children'
    ];

    overlayKeys.forEach((key) => {
        if (indexItem[key] !== undefined) {
            merged[key] = cloneJson(indexItem[key]);
        }
    });

    return merged;
}

function loadFileBackedMap(context, relativePath, indexItem) {
    const normalizedPath = String(relativePath || '').trim();
    const absolutePath = path.join(context.repoRoot, normalizedPath);
    const sourceItem = readJsonFile(absolutePath);
    return {
        sourceItem: mergeMapDefinitions(indexItem, sourceItem),
        dataUrl: normalizedPath
    };
}

function resolveMapSource(context, item, origin, writeGenerated = true) {
    if (origin.kind === 'file') {
        return {
            sourceItem: cloneJson(item),
            dataUrl: origin.path
        };
    }

    const explicitDataUrl = String(item.dataUrl || '').trim();
    if (explicitDataUrl) {
        return loadFileBackedMap(context, explicitDataUrl, item);
    }

    if (item.type === 'folder') {
        if (item.id) {
            const defaultFilePath = `maps/${item.id}.json`;
            const absoluteDefaultPath = path.join(context.repoRoot, defaultFilePath);
            if (fs.existsSync(absoluteDefaultPath)) {
                return loadFileBackedMap(context, defaultFilePath, item);
            }
        }
        return {
            sourceItem: cloneJson(item),
            dataUrl: ''
        };
    }

    if (hasInlineChildObjects(item) || hasInlinePayload(item)) {
        return {
            sourceItem: cloneJson(item),
            dataUrl: writeGenerated ? writeGeneratedMapData(context, item, hasInlineChildObjects(item)) : ''
        };
    }

    if (item.id) {
        return loadFileBackedMap(context, `maps/${item.id}.json`, item);
    }

    return {
        sourceItem: cloneJson(item),
        dataUrl: ''
    };
}

function toManifestItem(context, item, origin, ancestors = []) {
    const { sourceItem, dataUrl } = resolveMapSource(context, item, origin);
    const manifestItem = {};
    const keysToCopy = [
        'type',
        'id',
        'name',
        'status',
        'width',
        'height',
        'imageUrl',
        'mobileImageUrl',
        'imageUrlMobile',
        'smallImageUrl',
        'imageUrlSmall',
        'imageVariants',
        'tileSource',
        'latLonBounds',
        'scalePixels',
        'scaleKilometers',
        'scaleUnitName',
        'backgroundColor',
        'atmosphere',
        'visibility',
        'group',
        'category',
        'blurb',
        'selectorDescription',
        'summary',
        'description',
        'updatedAt',
        'lastEdited',
        'modifiedAt'
    ];

    keysToCopy.forEach((key) => {
        if (sourceItem[key] !== undefined) {
            manifestItem[key] = sourceItem[key];
        }
    });
    const points = Array.isArray(sourceItem.pointsOfInterest) ? sourceItem.pointsOfInterest : sourceItem.points;
    manifestItem.placeCount = Array.isArray(points) ? points.length : 0;
    manifestItem.regionCount = Array.isArray(sourceItem.regions) ? sourceItem.regions.length : 0;

    const generatedTileSource = buildGeneratedTileSource(context, sourceItem);
    if (generatedTileSource) {
        manifestItem.tileSource = generatedTileSource;
    }

    if (dataUrl) {
        manifestItem.dataUrl = dataUrl;
    }

    if (Array.isArray(sourceItem.children) && sourceItem.children.length > 0) {
        const childAncestors = [...ancestors, sourceItem.name || sourceItem.id].filter(Boolean);
        manifestItem.children = sourceItem.children.map((child) => {
            if (typeof child === 'string') {
                const childPath = `maps/${child}.json`;
                const childData = readJsonFile(path.join(context.repoRoot, childPath));
                return toManifestItem(context, childData, { kind: 'file', path: childPath }, childAncestors);
            }
            return toManifestItem(context, child, { kind: 'inline' }, childAncestors);
        });
    }

    buildSearchEntriesForMap(context, sourceItem, ancestors);
    return manifestItem;
}

function getManifestHierarchy(options = {}) {
    const repoRoot = path.resolve(options.repoRoot || path.resolve(__dirname, '..'));
    const context = buildGeneratorContext(repoRoot);
    const tree = options.tree || buildManifestTreeFromDocument(readJsonFile(context.sourceIndexPath));
    return collectManifestHierarchy(tree,
        id => readJsonFile(path.join(context.mapsDir, `${id}.json`)),
        node => resolveMapSource(context, node, { kind: 'inline' }, false).sourceItem);
}

function generateAtlasIndex(options = {}) {
    const repoRoot = path.resolve(options.repoRoot || path.resolve(__dirname, '..'));
    const context = buildGeneratorContext(repoRoot);
    const manifestDocument = readJsonFile(context.sourceIndexPath);
    const rawIndex = buildManifestTreeFromDocument(manifestDocument);
    if (!Array.isArray(rawIndex) || rawIndex.length === 0) {
        throw new Error('maps/maps.json must contain manifest entries.');
    }
    const expectedHierarchy = getManifestHierarchy({ repoRoot, tree: rawIndex });
    const atlasTree = rawIndex.map((item) => toManifestItem(context, item, { kind: 'inline' }));
    assertManifestCoverage(expectedHierarchy, atlasTree);
    const comparablePayload = {
        tree: atlasTree,
        searchIndex: context.searchEntries
    };
    const atlasIndex = {
        generatedAt: getGeneratedAtForNextAtlas(context.atlasIndexPath, comparablePayload),
        ...comparablePayload
    };

    const nextAtlasContent = stringifyJson(atlasIndex);
    const previousAtlasContent = fs.existsSync(context.atlasIndexPath)
        ? fs.readFileSync(context.atlasIndexPath, 'utf8')
        : '';
    if (nextAtlasContent !== previousAtlasContent) {
        fs.writeFileSync(context.atlasIndexPath, nextAtlasContent);
    }
    return {
        atlasIndex,
        atlasIndexPath: context.atlasIndexPath,
        searchEntryCount: context.searchEntries.length
    };
}

if (require.main === module) {
    const result = generateAtlasIndex();
    const repoRoot = path.resolve(__dirname, '..');
    console.log(`Wrote ${path.relative(repoRoot, result.atlasIndexPath)} with ${result.searchEntryCount} search entries.`);
}

module.exports = {
    generateAtlasIndex,
    getManifestHierarchy
};
