// Both AR paths use the exact gallery triangles, never the canvas fit or zoom.
// The input is Z-up in hundredths of a millimetre. AR is Y-up in metres.
export function geometry(mesh, hardware, baseOnly, angle) {
    const { points } = mesh;
    const base = mesh[hardware];
    let bottom = Infinity;
    for (const index of base) bottom = Math.min(bottom, points[3 * index + 2]);

    // Center the footprint, including both lamps in Better Together.
    let left = Infinity, right = -Infinity, front = -Infinity, back = Infinity;
    for (const index of base) {
        const i = index * 3;
        if (points[i + 2] !== bottom) continue;
        left = Math.min(left, points[i]);
        right = Math.max(right, points[i]);
        back = Math.min(back, points[i + 1]);
        front = Math.max(front, points[i + 1]);
    }
    const cx = (left + right) / 2, cy = (back + front) / 2;
    const c = Math.cos(angle * Math.PI / 180), s = Math.sin(angle * Math.PI / 180);

    // Compact each part independently so unused hardware can't affect the
    // bounds, placement or shadows calculated by the system viewer.
    function part(indices) {
        const positions = [];
        const local = new Map();
        const faces = indices.map(index => {
            if (!local.has(index)) {
                local.set(index, local.size);
                const i = 3 * index;
                const x = points[i] - cx, y = points[i + 1] - cy;
                positions.push((c * y - s * x) / 100000, (points[i + 2] - bottom) / 100000,
                    (c * x + s * y) / 100000);
            }
            return local.get(index);
        });
        return { positions: new Float32Array(positions), faces };
    }

    const lamp = { Base: part(base) };
    if (!baseOnly) {
        if (mesh.canopy.length) lamp.Canopy = part(mesh.canopy);
        lamp.Diffuser = part(mesh.diffuser);
    }
    return lamp;
}
