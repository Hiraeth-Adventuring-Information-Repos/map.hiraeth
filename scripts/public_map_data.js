// Check before projecting features into search or routing, where the original
// visibility field can be lost. Also catch editorial labels in flattened text.
const restrictedLabel = /\b[gd]m[\s-]+(?:only|information|notes?|secrets?)\b/i;

function assertPublicMapData(document, source) {
    function visit(value) {
        if (typeof value === 'string') {
            if (restrictedLabel.test(value)) throw new Error(`GM-only text in ${source}`);
            return;
        }
        if (!value || typeof value !== 'object') return;
        if (Array.isArray(value)) return value.forEach(visit);
        if (Object.hasOwn(value, 'visibility') && value.visibility !== '' &&
            (typeof value.visibility !== 'string' || value.visibility.trim().toLowerCase() !== 'public')) {
            throw new Error(`Non-public visibility in ${source}`);
        }
        // Authoring fields can hold private prose without a visibility flag or heading.
        if (value.gmNotes || value.gmOverview) throw new Error(`GM-only fields in ${source}`);
        for (const key of Object.keys(value)) visit(value[key]);
    }
    visit(document);
}

module.exports = { assertPublicMapData };
