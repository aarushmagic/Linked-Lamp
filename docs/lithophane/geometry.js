// Dimensions in mm from the common Standard diffuser STEP. Print coordinates
// start at the closed end on the bed. The open rim is the LAST 4 mm.
const Lithophane = (() => {
    const outer = 44.9012596571347, skin = .4, inner = outer - skin;
    const height = 77.2, rim = 4, roof = 1, stop = height - rim;
    const columns = 224, rows = 320, dz = (stop - roof) / rows;
    const padding = 3, slope = .94;
    const half = inner / Math.sqrt(3);
    const wallSize = [2 * (half - padding), stop - roof - 2 * padding];
    // A wrapped wall extends to both corners. Moving a hexagon's apothem
    // by 1 mm moves its corners by 2/sqrt(3) mm, so allow for that travel
    // in both the vertical slope limit and the two end ramps.
    const wrapPadding = 3.2, wrapSlope = .85;
    const wrapSize = [2 * half, stop - roof - 2 * wrapPadding];
    // A flat border separates the top relief from the thickest possible wall.
    const topRadius = inner - padding;
    const topSize = [4 * topRadius / Math.sqrt(3), 2 * topRadius];
    const clamp = n => Math.max(0, Math.min(1, n));

    // u and v are always as seen by someone looking at the assembled lamp.
    // Bilinear sampling also extends the last pixels into the tapered borders.
    function thickness(face, u, v) {
        const { pixels, width, height } = face.photo;
        const x = clamp(u) * (width - 1), y = clamp(v) * (height - 1);
        const i = Math.floor(x), j = Math.floor(y), a = j * width + i;
        const b = Math.min(height - 1, j + 1) * width + i;
        const step = i + 1 < width ? 1 : 0;
        const upper = pixels[a] + (pixels[a + step] - pixels[a]) * (x - i);
        const lower = pixels[b] + (pixels[b + step] - pixels[b]) * (x - i);
        const gray = upper + (lower - upper) * (y - j);
        return .8 + 2.2 * face.intensity * (1 - gray / 255);
    }

    function topThickness(face, x, y) {
        if (!face) return roof;
        const distance = Math.max(Math.abs(x), (Math.abs(x) + Math.sqrt(3) * Math.abs(y)) / 2);
        const weight = clamp((topRadius - distance) / 1.5);
        return roof + weight * (thickness(face, .5 + y / topSize[0], .5 + x / topSize[1]) - roof);
    }

    // Independent photos taper to the Standard 0.40 mm skin on all sides.
    // In a panorama the first and last columns are shared with neighbours.
    function relief(face) {
        const field = new Float32Array((columns + 1) * (rows + 1));
        if (!face) return field;
        const span = (face.outside ? outer : inner) / Math.sqrt(3);
        const ramp = face.wrap ? wrapPadding : padding;
        const rise = (face.wrap ? wrapSlope : slope) * dz;
        const photoHeight = face.wrap ? wrapSize[1] : wallSize[1];
        const backward = new Float32Array(rows + 1);
        for (let i = 0; i <= columns; i++) {
            const x = span * (2 * i / columns - 1);
            const u = face.wrap ? i / columns : .5 + x / wallSize[0];
            const edge = face.wrap ? 1 : clamp((span - Math.abs(x)) / padding);
            if (!edge) continue;
            const start = i * (rows + 1);
            for (let j = 1; j < rows; j++) {
                const v = .5 + (j - rows / 2) * dz / photoHeight;
                const fade = Math.min(edge, j * dz / ramp, (rows - j) * dz / ramp);
                field[start + j] = (thickness(face, u, v) - skin) * fade;
            }
            // Bound expansion in the print direction only. Average two
            // admissible profiles so a sharp dark edge isn't simply erased.
            // The ramps already respect this bound at both endpoints.
            for (let j = rows - 1; j >= 0; j--) {
                backward[j] = Math.max(field[start + j], backward[j + 1] - rise);
            }
            let forward = 0;
            for (let j = 1; j < rows; j++) {
                forward = Math.min(field[start + j], forward + rise);
                field[start + j] = (forward + backward[j]) / 2;
            }
        }
        return field;
    }

    // Shared corner coordinates avoid even floating-point cracks at seams.
    const corners = [[1,-1], [1,1], [0,2], [-1,1], [-1,-1], [0,-2], [1,-1]];
    function edge(side, i, n, radius, z, depth = 0) {
        const a = corners[side], b = corners[side + 1];
        const x = radius * ((n-i)*a[0] + i*b[0]) / n + depth * (a[0]+b[0])/2;
        const y = (radius * ((n-i)*a[1] + i*b[1]) / n + depth * (a[1]+b[1])/2) / Math.sqrt(3);
        // Rotate 180 degrees around X to go from assembly to print orientation.
        return [x, -y, z];
    }

    // Emit binary STL directly, retaining only two strips of vertices at once.
    // Flat faces need only a fan with the same boundary as their neighbours.
    function stl(faces) {
        if (faces.some(face => face?.wrap)) {
            for (let i = 0; i < 6; i++) {
                if (!faces[i]?.wrap || faces[i].outside !== faces[0].outside) {
                    throw new Error('A panorama needs six walls on the same surface');
                }
            }
        }
        const last = rows + 1;
        let count = 6 * columns * 3; // bed and annular open rim
        count += faces[6] ? 6 * columns ** 2 : 6 * columns;
        for (let side = 0; side < 6; side++) {
            for (const outside of [false, true]) {
                const intervals = last + Number(outside);
                count += faces[side] && !!faces[side].outside === outside
                    ? 2 * columns * intervals : 2 * (columns + intervals);
            }
        }
        const data = new Uint8Array(84 + 50 * count);
        data.set(new TextEncoder().encode('Linked Lamp lithophane | mm | closed end down'));
        const view = new DataView(data.buffer);
        view.setUint32(80, count, true);
        let offset = 84;
        function vertex(x, y, z) {
            view.setFloat32(offset, x, true);
            view.setFloat32(offset + 4, y, true);
            view.setFloat32(offset + 8, z, true);
            offset += 12;
        }
        function triangle(a, b, c, flip) {
            if (flip) [b, c] = [c, b];
            const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
            const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
            const x = uy*vz-uz*vy, y = uz*vx-ux*vz, z = ux*vy-uy*vx;
            const length = Math.sqrt(x*x + y*y + z*z);
            vertex(x/length, y/length, z/length);
            vertex(a[0], a[1], a[2]);
            vertex(b[0], b[1], b[2]);
            vertex(c[0], c[1], c[2]);
            offset += 2;
        }
        function quad(a, b, c, d, flip) {
            triangle(a, b, c, flip);
            triangle(a, c, d, flip);
        }

        function wall(side, outside, field) {
            const radius = outside ? outer : inner;
            const first = outside ? -1 : 0;
            function point(i, j) {
                // The entire rim is a separate straight strip. No pixels
                // are sampled there, even when relief is on the exterior.
                const z = j < 0 ? 0 : j === last ? height : roof + j * dz;
                const extra = field && j > 0 && j < rows ? field[i * (rows + 1) + j] : 0;
                const depth = outside ? extra : -extra;
                // Scale along rays from the centre so both walls meet on
                // the corner bisector even as their shared thickness varies.
                if (field && faces[side].wrap) return edge(side, i, columns, radius + depth, z);
                return edge(side, i, columns, radius, z, depth);
            }
            if (!field) {
                const center = point(columns / 2, rows / 2);
                for (let i = 0; i < columns; i++) {
                    triangle(center, point(i, first), point(i+1, first), outside);
                    triangle(center, point(i+1, last), point(i, last), outside);
                }
                for (let j = first; j < last; j++) {
                    triangle(center, point(columns, j), point(columns, j+1), outside);
                    triangle(center, point(0, j+1), point(0, j), outside);
                }
                return;
            }
            let previous;
            for (let i = 0; i <= columns; i++) {
                const strip = [];
                for (let j = first; j <= last; j++) strip.push(point(i, j));
                if (previous) {
                    for (let j = 1; j < strip.length; j++) {
                        quad(previous[j-1], strip[j-1], strip[j], previous[j], outside);
                    }
                }
                previous = strip;
            }
        }

        const top = faces[6];
        const center = [0, 0, topThickness(top, 0, 0)];
        for (let side = 0; side < 6; side++) {
            const face = faces[side];
            wall(side, false, face && !face.outside ? relief(face) : null);
            wall(side, true, face?.outside ? relief(face) : null);
            for (let i = 0; i < columns; i++) {
                triangle([0,0,0], edge(side, i, columns, outer, 0), edge(side, i+1, columns, outer, 0));
                quad(edge(side, i, columns, inner, height), edge(side, i, columns, outer, height),
                    edge(side, i+1, columns, outer, height), edge(side, i+1, columns, inner, height), true);
                if (!top) triangle(center, edge(side, i, columns, inner, roof),
                    edge(side, i+1, columns, inner, roof), true);
            }
            // Six triangular lattices tile the inside of the hexagonal lid.
            // The bed side is always a solid, flat plane regardless of settings.
            if (!top) continue;
            let previous = [center];
            for (let n = 1; n <= columns; n++) {
                const strip = [];
                for (let i = 0; i <= n; i++) {
                    const p = edge(side, i, n, inner * n / columns, roof);
                    p[2] = topThickness(top, p[0], -p[1]);
                    strip.push(p);
                    if (i > 0) triangle(previous[i-1], strip[i-1], p, true);
                    if (i > 0 && i < n) triangle(previous[i-1], p, previous[i], true);
                }
                previous = strip;
            }
        }
        if (offset !== data.length) throw new Error('Incomplete diffuser mesh');
        return data;
    }

    return { outer, inner, skin, height, rim, roof, columns, rows, wallSize, wrapSize, topSize,
        relief, topThickness, stl };
})();

if (typeof module !== 'undefined') module.exports = Lithophane;
