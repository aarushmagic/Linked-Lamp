// The on-screen table and Printing.txt share the same slicer settings.
const diffuserSettings = [
    ['Filament', 'White PLA that lets light through'],
    ['Nozzle', '0.4 mm'],
    ['Layer height', '0.12 mm'],
    ['Wall generator', 'Arachne (variable width)'],
    ['Wall loops', '3'],
    ['Line width', '0.38 mm (default, inner wall and outer wall)'],
    ['Infill', '100% zig-zag'],
    ['Supports', 'Off'],
    ['Vase mode', 'Off']
];

// No fetch or remote ZIP library. Only the selected base, the solid and
// print notes are included. Never include image files, names or metadata.
async function lampArchive(base, stl) {
    const encoder = new TextEncoder();
    const notes = encoder.encode(`Linked Lamp | Lithophane

Import both files in millimeters at 100% scale. Print each part separately.

1. PRINT THE DIFFUSER (STL)
Leave the STL as supplied, with the flat top on the bed and the open
end facing up.

3D Slicer settings for the diffuser
---------------------------------------------------------------
${diffuserSettings.map(([name, value]) => name.padEnd(20) + value).join('\n')}

Check the last few layers in the slicer preview. Each should form one
unbroken hexagon. Arachne adjusts the line width to match the rim's
0.40 mm thickness. Check that the photo areas are solid.

2. PRINT THE STANDARD BASE (STEP)
Use your usual settings for the base. Place the flat bottom on the bed.
Check the bridge over the USB-C opening in the preview.

3. FIT THE PARTS TOGETHER
Let both parts cool. Line up the corners and slide the diffuser over
the raised lip on the base. The model leaves a smooth band 4 mm tall
around the opening for this fit.

Use white light to view the photos. Contrast depends on the filament
and LEDs. The flat top shows fewer shades than the upright walls.
`);
    return enclosureArchive(base, 'Linked Lamp - Lithophane.stl', stl, notes);
}

// Standard STEP data is precompressed by tools/build_designs.py. A custom
// base arrives as raw STL bytes and uses a stored ZIP entry.
async function enclosureArchive(base, filename, stl, notes, settings) {
    const encoder = new TextEncoder();
    const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
        for (let k = 0; k < 8; k++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
        return value;
    });
    function entry(name, data) {
        let crc = -1;
        for (let i = 0; i < data.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ data[i]) & 255];
        return { name, data, size: data.length, crc: ~crc, method: 0 };
    }
    const shade = entry(filename, stl);
    if (typeof CompressionStream !== 'undefined') {
        const stream = new Blob([stl]).stream().pipeThrough(new CompressionStream('deflate'));
        const compressed = await new Response(stream).arrayBuffer();
        // Remove the zlib wrapper to get a raw DEFLATE stream.
        shade.data = new Uint8Array(compressed, 2, compressed.byteLength - 6);
        shade.method = 8;
    }
    const entries = [
        typeof base.data === 'string'
            ? { ...base, method: 8, data: Uint8Array.from(atob(base.data), c => c.charCodeAt(0)) }
            : entry(base.name, base.data),
        shade, entry('Printing.txt', notes)
    ];
    if (settings) entries.push(entry('Design.json', encoder.encode(JSON.stringify(settings, null, 2))));
    const files = [], directory = [];
    let offset = 0, directorySize = 0;
    for (const file of entries) {
        const name = encoder.encode(file.name);
        const header = new DataView(new ArrayBuffer(30));
        header.setUint32(0, 0x04034b50, true);
        header.setUint16(4, 20, true);
        header.setUint16(8, file.method, true);
        header.setUint16(12, 33, true);
        header.setUint32(14, file.crc, true);
        header.setUint32(18, file.data.length, true);
        header.setUint32(22, file.size, true);
        header.setUint16(26, name.length, true);
        files.push(header, name, file.data);

        const record = new DataView(new ArrayBuffer(46));
        record.setUint32(0, 0x02014b50, true);
        record.setUint16(4, 20, true);
        new Uint8Array(record.buffer, 6).set(new Uint8Array(header.buffer, 4));
        record.setUint32(42, offset, true);
        directory.push(record, name);
        directorySize += record.byteLength + name.length;
        offset += header.byteLength + name.length + file.data.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, entries.length, true);
    end.setUint16(10, entries.length, true);
    end.setUint32(12, directorySize, true);
    end.setUint32(16, offset, true);
    return new Blob([...files, ...directory, end], { type: 'application/zip' });
}

if (typeof module !== 'undefined') {
    module.exports = lampArchive;
    module.exports.enclosureArchive = enclosureArchive;
}
