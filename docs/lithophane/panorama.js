// Grayscale strip in viewing order. Five samples per degree gives whole
// degree rotations without resampling the photo on every slider movement.
const Panorama = (() => {
    const width = 360 * 5, overlap = 12 * 5;

    function frame([wallWidth, wallHeight], blend) {
        return [width + (blend ? overlap : 0), Math.round(width / 6 * wallHeight / wallWidth)];
    }

    // With blending enabled the crop includes an extra 12 degrees. Overlap
    // the ends symmetrically, keeping the join at column zero and the same
    // scale in both directions. Leave all other pixels untouched.
    function loop(photo) {
        if (photo.width === width) return photo;
        const { height, pixels: source } = photo;
        const pixels = new Uint8ClampedArray(width * height);
        for (let y = 0; y < height; y++) {
            const row = y * photo.width, start = row + overlap / 2;
            pixels.set(source.subarray(start, start + width), y * width);
            for (let x = 0; x < overlap; x++) {
                const t = x / (overlap - 1), weight = t * t * (3 - 2 * t);
                const index = (x + width - overlap / 2) % width;
                pixels[y * width + index] = source[row + x] * weight + source[row + width + x] * (1 - weight);
            }
        }
        return { width, height, pixels };
    }

    // Include one shared sample at each boundary. This also closes the
    // sixth panel onto the first when the photo seam is mid-wall.
    function panels(strip, degrees) {
        const { width, height, pixels } = strip;
        const span = width / 6;
        const offset = Math.round(width * (degrees % 360) / 360);
        return Array.from({ length: 6 }, (_, side) => {
            const start = (side * span + width - offset) % width;
            const panel = new Uint8ClampedArray((span + 1) * height);
            const count = Math.min(span + 1, width - start);
            for (let y = 0; y < height; y++) {
                const row = y * width, dest = y * (span + 1);
                panel.set(pixels.subarray(row + start, row + start + count), dest);
                if (count <= span) panel.set(pixels.subarray(row, row + span + 1 - count), dest + count);
            }
            return { width: span + 1, height, pixels: panel };
        });
    }

    return { frame, loop, panels };
})();

if (typeof module !== 'undefined') module.exports = Panorama;
