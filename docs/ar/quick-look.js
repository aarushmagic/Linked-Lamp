export { geometry } from './geometry.js';

// Quick Look reads a single uncompressed, 64-byte-aligned USD layer.
// The 34-byte filename plus the 30-byte ZIP header aligns the layer exactly.
function packageLayer(source) {
    const encoder = new TextEncoder();
    const filename = encoder.encode('linked-lamp-true-size-preview.usda');
    const data = encoder.encode(source);
    let crc = 0xffffffff;
    for (const byte of data) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }

    const header = new DataView(new ArrayBuffer(30));
    header.setUint32(0, 0x04034b50, true);
    header.setUint16(4, 20, true);
    header.setUint16(12, 33, true); // 1980-01-01
    header.setUint32(14, ~crc, true);
    header.setUint32(18, data.length, true);
    header.setUint32(22, data.length, true);
    header.setUint16(26, filename.length, true);
    const directory = new DataView(new ArrayBuffer(46));
    directory.setUint32(0, 0x02014b50, true);
    directory.setUint16(4, 20, true);
    new Uint8Array(directory.buffer, 6).set(new Uint8Array(header.buffer, 4));
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, 1, true);
    end.setUint16(10, 1, true);
    end.setUint32(12, directory.byteLength + filename.length, true);
    end.setUint32(16, 64 + data.length, true);
    return new Blob([header, filename, data, directory, filename, end], { type: 'model/vnd.usdz+zip' });
}

function linearRGB(hex) {
    return hex.slice(1).match(/../g).map(pair => {
        const c = parseInt(pair, 16) / 255;
        return (c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4).toFixed(6);
    });
}

function meshText([name, { positions, faces }]) {
    const vertices = [];
    for (let i = 0; i < positions.length; i += 3) {
        vertices.push(`(${positions[i].toFixed(7)},${positions[i+1].toFixed(7)},${positions[i+2].toFixed(7)})`);
    }
    return `
    def Mesh "${name}" (prepend apiSchemas = ["MaterialBindingAPI"]) {
        uniform token subdivisionScheme = "none"
        point3f[] points = [${vertices}]
        int[] faceVertexCounts = [${new Array(faces.length / 3).fill(3)}]
        int[] faceVertexIndices = [${faces}]
        rel material:binding = </Lamp/${name === 'Diffuser' ? 'Shade' : 'Filament'}>
    }`;
}

function material(name) {
    return `
    def Material "${name}" {
        token outputs:surface.connect = </Lamp/${name}/Surface.outputs:surface>
        def Shader "Surface" {
            uniform token info:id = "UsdPreviewSurface"
            float inputs:roughness = 0.64
            token outputs:surface
        }
    }`;
}

// Variants belong on the default prim for Quick Look's configuration menu.
// Only the shader inputs vary. Each mesh is stored once, even for a custom color.
function variants(set, target, options) {
    return `
    variantSet "${set}" = {
        ${Object.entries(options).map(([name, inputs]) => `"${name}" {
            over "${target}" {
                over "Surface" {
                    ${inputs}
                }
            }
        }`).join('\n        ')}
    }`;
}

export function usdz(lamp, swatches, color, on) {
    const colors = { ...swatches };
    const selected = Object.keys(colors).find(key => colors[key] === color) || 'Custom';
    colors[selected] = color;
    for (const name in colors) colors[name] = `color3f inputs:diffuseColor = (${linearRGB(colors[name])})`;
    const lights = {
        Off: 'color3f inputs:diffuseColor = (0.86, 0.86, 0.86)\n                    color3f inputs:emissiveColor = (0, 0, 0)',
        On: 'color3f inputs:diffuseColor = (0.48, 0.36, 0.19)\n                    color3f inputs:emissiveColor = (0.84, 0.53, 0.20)'
    };
    return packageLayer(`#usda 1.0
(
    defaultPrim = "Lamp"
    metersPerUnit = 1
    upAxis = "Y"
)
def Xform "Lamp" (
    variants = {
        string Color = "${selected}"
        ${lamp.Diffuser ? `string Light = "${on ? 'On' : 'Off'}"` : ''}
    }
    prepend variantSets = [${lamp.Diffuser ? '"Color", "Light"' : '"Color"'}]
) {
    token preliminary:anchoring:type = "plane"
    token preliminary:planeAnchoring:alignment = "horizontal"
    ${Object.entries(lamp).map(meshText).join('\n')}
    ${material('Filament')}
    ${variants('Color', 'Filament', colors)}
    ${lamp.Diffuser ? material('Shade') + variants('Light', 'Shade', lights) : ''}
}
`);
}
