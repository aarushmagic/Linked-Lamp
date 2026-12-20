// Coordinates are sRGB channel ratios, independent of screen brightness.
// Slots match ColorProfile in firmware/color_calibration.h.
const cube = Array.from({ length: 27 }, (_, i) =>
    [Math.floor(i / 9), Math.floor(i / 3) % 3, i % 3].map(c => c / 2));
const slots = cube.map((_, i) => i).filter(i =>
    cube[i].includes(1) && cube[i].filter(Boolean).length > 1);

export const hex = (rgb, peak = 255) => rgb.map(c =>
    Math.round(c * peak).toString(16).padStart(2, "0")).join("");

export function shade(hue, saturation) {
    return [5, 3, 1].map(offset => {
        const k = (offset + hue / 60 + 6) % 6;
        return 1 - saturation * Math.max(0, Math.min(k, 4 - k, 1));
    });
}

function hueOf([r, g, b]) {
    const delta = 1 - Math.min(r, g, b);
    if (delta === 0) return 0;
    const sector = r === 1 ? (g - b) / delta : g === 1 ? 2 + (b - r) / delta : 4 + (r - g) / delta;
    return (sector * 60 + 360) % 360;
}

// Both axes run from -1 to 1, with the lamp's intended color at (0, 0).
// Fine-tune samples the same surface at 2.5x around the selected point.
export function colorField(center, focus) {
    const hue = hueOf(center), saturation = 1 - Math.min(...center);
    const scale = .4, pale = .08;
    return (x, y) => {
        if (focus) {
            x = focus.x + scale * x;
            y = focus.y + scale * y;
        }
        if (x === 0 && y === 0) return center;
        if (saturation === 0) {
            // Warm to cool horizontally, green to magenta vertically.
            const angle = 210 + Math.atan2(y, x) * 180 / Math.PI;
            return shade(angle, .4 * Math.hypot(x, y));
        }
        const h = hue + 60 * x;
        // Extend the lightest tints up to white when zooming at the top edge.
        if (y < -1) return shade(h, pale * Math.max(0, 1 + (y + 1) / scale));
        if (y < 0) return shade(h, saturation + y * (saturation - pale));
        // Moving down enriches pastels, then softens fully saturated colors.
        return shade(h, 1 - Math.abs(1 - saturation - .5 * y));
    };
}

// Walk the color wheel, then the softer tints. Pure LED colors are anchors.
const order = [26, 21, 24, 15, 7, 8, 5, 11, 20, 19, 22, 25, 16, 17, 14, 23];
export const tests = [90, 255].flatMap(peak => order.map(index => ({
    index, peak, rgb: cube[index], value: hex(cube[index], peak)
})));

const distance = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;

// Predict the observed color between four measured points on a cube face.
function observed(plane, fixed, x, y) {
    const stride = [9, 3, 1];
    const dx = stride[(fixed + 1) % 3], dy = stride[(fixed + 2) % 3];
    const i = x >= .5 ? 1 : 0, j = y >= .5 ? 1 : 0;
    const a = 2 * stride[fixed] + i * dx + j * dy;
    const u = 2 * x - i, v = 2 * y - j;
    const result = [0, 1, 2].map(c =>
        (1 - u) * ((1 - v) * plane[a][c] + v * plane[a + dy][c]) +
        u * ((1 - v) * plane[a + dx][c] + v * plane[a + dx + dy][c]));
    const peak = Math.max(...result);
    return result.map(c => c / peak);
}

// Invert the measurements in the browser. A global search tolerates large hue
// errors and overlapping matches. Prefer small changes for ambiguous colors.
function invert(plane) {
    const best = slots.map(i => ({ target: cube[i], cost: Infinity }));
    function consider(entry, face, x, y, prediction) {
        const input = [1, 1, 1];
        input[(face + 1) % 3] = x;
        input[(face + 2) % 3] = y;
        const cost = distance(entry.target, prediction) + .06 * distance(entry.target, input);
        if (cost < entry.cost) Object.assign(entry, { cost, face, x, y, input });
    }
    for (let face = 0; face < 3; face++) {
        for (let x = 0; x <= 1; x += 1/32) {
            for (let y = 0; y <= 1; y += 1/32) {
                const prediction = observed(plane, face, x, y);
                for (const entry of best) consider(entry, face, x, y, prediction);
            }
        }
    }
    return best.map(entry => {
        for (let d = 1/64; d >= 1/512; d /= 2) {
            const { face, x, y } = entry;
            for (const u of [x - d, x, x + d]) {
                for (const v of [y - d, y, y + d]) {
                    if (u >= 0 && u <= 1 && v >= 0 && v <= 1)
                        consider(entry, face, u, v, observed(plane, face, u, v));
                }
            }
        }
        return hex(entry.input);
    }).join("");
}

export function fitProfile(matches) {
    const planes = [cube.slice(), cube.slice()];
    tests.forEach(({ peak, index }, i) => {
        const rgb = matches[i];
        if (rgb?.length !== 3 || Math.max(...rgb) !== 1 || Math.min(...rgb) < 0)
            throw new Error("Each test needs a color match.");
        planes[peak === 90 ? 0 : 1][index] = rgb;
    });
    return planes.map(invert).join("");
}
