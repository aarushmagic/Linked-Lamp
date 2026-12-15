// Each side owns a retained shared_presets topic. A change only replaces that
// side's snapshot, so simultaneous saves of different signals cannot erase one
// another. The separate personal presets list determines the display order.
const PresetSharing = (() => {
    const hexColor = /^#[0-9a-f]{6}$/i;

    function newId() {
        const bytes = crypto.getRandomValues(new Uint32Array(4));
        return "p_" + Array.from(bytes, n => n.toString(16).padStart(8, "0")).join("");
    }

    function validSignal(signal, id) {
        if (!signal || signal.id !== id || signal.shared !== true ||
            typeof signal.name !== "string" || !signal.name.trim() || signal.name.length > 20 ||
            typeof signal.color !== "string" || !hexColor.test(signal.color)) return false;
        if (!signal.type) return true;
        return signal.type === "cycle" && Array.isArray(signal.colors) &&
            signal.colors.length >= 2 && signal.colors.length <= 50 &&
            signal.colors.every(c => c && typeof c.hex === "string" && hexColor.test(c.hex) &&
                Number.isInteger(c.hold) && c.hold >= 1 && c.hold <= 600 &&
                Number.isInteger(c.trans) && c.trans >= 0 && c.trans <= 600);
    }

    // A null signal records a removal, so a stale retained edit from the other
    // side cannot resurrect a deleted or unshared preset on a fresh install.
    function change(latest, by, id, signal) {
        const revision = (latest.get(id)?.revision || 0) + 1;
        return { id, by, revision, signal };
    }

    function merge(latest, records) {
        let changed = false;
        for (const record of records) {
            if (!record || typeof record.id !== "string" || !/^p_[a-zA-Z0-9_-]+$/.test(record.id) ||
                !["A", "B"].includes(record.by) ||
                !Number.isSafeInteger(record.revision) || record.revision < 1 ||
                (record.signal !== null && !validSignal(record.signal, record.id))) continue;
            const previous = latest.get(record.id);
            if (previous) {
                if (record.revision < previous.revision) continue;
                if (record.revision === previous.revision) {
                    // Concurrent changes converge regardless of arrival order.
                    // Removal wins over edits, then use device ID as a tie-break.
                    if (previous.signal === null && record.signal !== null) continue;
                    if (!!record.signal === !!previous.signal && record.by <= previous.by) continue;
                }
            }
            latest.set(record.id, record);
            changed = true;
        }
        return changed;
    }

    function apply(list, latest, deviceId) {
        const result = [];
        const seen = new Set();
        for (const item of list) {
            const record = latest.get(item.id);
            if (item.shared && record) {
                // Re-sharing starts a new placement, even if this device was
                // offline throughout the unshare and still has the old order.
                if (record.signal && item.sharedSince !== record.signal.sharedSince) continue;
                if (record.signal && !seen.has(item.id)) result.push(record.signal);
                seen.add(item.id);
            } else if (!item.shared && record?.signal) {
                if (record.by === deviceId) continue; // Our own conversion.
                // Legacy timestamp IDs could collide across two private lists.
                // Preserve the unrelated private signal under a local ID.
                result.push({ ...item, id: newId() });
            } else {
                result.push(item);
            }
        }
        for (const { id, signal } of latest.values()) {
            if (signal && !seen.has(id)) result.push(signal);
        }
        return result;
    }

    return { newId, change, merge, apply };
})();

if (typeof module !== "undefined") module.exports = PresetSharing;
