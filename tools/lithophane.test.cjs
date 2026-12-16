// node --test tools/lithophane.test.cjs (Node 22.13+)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { inflateRawSync, crc32 } = require('node:zlib');
const model = require('../docs/lithophane/geometry.js');
const archive = require('../docs/lithophane/archive.js');
const { columns, rows } = model;
const black = { width: 1, height: 1, pixels: [0] };
const gradient = { width: 2, height: 2, pixels: [255, 170, 85, 0] };
const face = (photo, outside = false, intensity = 1) => ({ photo, outside, intensity });
const close = (a,b) => assert.ok(Math.abs(a-b) < .00001, a + ' differs from ' + b);

test('darker pixels add material in the same viewing direction on either surface', () => {
    for (const outside of [false,true]) {
        const relief = model.relief(face(gradient, outside));
        const sample = (x,y) => relief[(x*columns)*(rows+1) + y*rows];
        assert.ok(sample(.25,.25) < sample(.75,.25));
        assert.ok(sample(.75,.25) < sample(.25,.75));
        assert.ok(sample(.25,.75) < sample(.75,.75));
        close(sample(.5,.5) + .4, 1.9);
        const center = columns/2*(rows+1)+rows/2;
        for (const intensity of [0,.25,1]) {
            close(model.relief(face(black, outside, intensity))[center] + .4, .8 + 2.2*intensity);
        }
    }
    // Looking down with wall 1 at the bottom, +Y is right and +X is down.
    const top = face(gradient);
    assert.ok(model.topThickness(top,-15,-15) < model.topThickness(top,-15,15));
    assert.ok(model.topThickness(top,-15,15) < model.topThickness(top,15,15));
    close(model.topThickness(face(black),0,0), 3);
});

test('mixed, maximum relief forms a closed oriented STL with a flat bed and unmodified 4 mm rim', () => {
    const stripes = { width: 1, height: 120, pixels: Array.from({length:120}, (_,i) => i%2*255) };
    const faces = [face(black), face(black,true), face(stripes), face(stripes,true), null, null, face(black,true)];
    const data = Buffer.from(model.stl(faces).buffer);
    assert.equal(data.length, 84 + 50*data.readUInt32LE(80));
    const open = new Set();
    const coord = offset => data.readFloatLE(offset);
    const point = offset => [coord(offset),coord(offset+4),coord(offset+8)];
    const key = ([x,y,z]) => [x,y,z].join(',');
    function edge(a,b) {
        if (open.delete(b + '/' + a)) return;
        const directed = a + '/' + b;
        if (open.has(directed)) assert.fail('Repeated directed edge');
        open.add(directed);
    }
    let low = Infinity, high = -Infinity, rimArea = 0, bedArea = 0;
    for (let i = 84; i < data.length; i += 50) {
        const a = point(i+12), b = point(i+24), c = point(i+36);
        const ka = key(a), kb = key(b), kc = key(c);
        edge(ka,kb);
        edge(kb,kc);
        edge(kc,ka);
        const nz = coord(i+8);
        const min = Math.min(a[2],b[2],c[2]), max = Math.max(a[2],b[2],c[2]);
        low = Math.min(low, min);
        high = Math.max(high, max);
        if (max > 0 && !(nz >= -Math.SQRT1_2)) assert.fail('Overhang exceeds 45 degrees');
        const area = ((b[0]-a[0])*(c[1]-a[1]) - (b[1]-a[1])*(c[0]-a[0])) / 2;
        if (max === 0) bedArea -= area;
        if (min > 77.19) rimArea += area;
        else if (max > 73.2) {
            // Even a triangle spanning the rim boundary must lie on one
            // of the two original hexagons for its entire length.
            for (const [x,y] of [a,b,c]) {
                const apothem = Math.max(Math.abs(x), (Math.abs(x)+Math.sqrt(3)*Math.abs(y))/2);
                close(apothem, apothem > 44.7 ? 44.901259657 : 44.501259657);
            }
            close(nz,0);
        }
    }
    assert.equal(open.size, 0);
    close(low,0);
    close(high,77.2);
    assert.ok(Math.abs(bedArea - 2*Math.sqrt(3)*model.outer**2) < .01);
    assert.ok(Math.abs(rimArea - 2*Math.sqrt(3)*(model.outer**2-model.inner**2)) < .01);
});

test('ZIP files contain only the original hardware STEP, the generated STL and printing notes', async () => {
    const source = fs.readFileSync(path.join(__dirname,'../docs/lithophane/bases.js'),'utf8');
    const bases = vm.runInNewContext(source + '\nstandardBases');
    const stl = Buffer.from(model.stl([face(gradient)]).buffer);
    for (const [id,folder] of [['pcb','PCB Lamp - 100mm Hexagon'],['neopixel','Neopixel Lamp - 67mm Ring']]) {
        const base = bases[id];
        const file = Buffer.from(await (await archive(base, stl)).arrayBuffer());
        const entries = {};
        let i = 0;
        while (file.readUInt32LE(i) === 0x04034b50) {
            const start = i+30+file.readUInt16LE(i+26);
            const name = file.toString('utf8',i+30,start);
            const end = start+file.readUInt32LE(i+18);
            const bytes = file.subarray(start,end);
            const entry = file.readUInt16LE(i+8) === 8 ? inflateRawSync(bytes) : bytes;
            assert.equal(entry.length, file.readUInt32LE(i+22));
            assert.equal(crc32(entry), file.readUInt32LE(i+14));
            entries[name] = entry;
            i = end;
        }
        assert.equal(file.readUInt32LE(file.length-6),i);
        assert.deepEqual(Object.keys(entries),[base.name,'Linked Lamp - Lithophane.stl','Printing.txt']);
        assert.deepEqual(entries[base.name],fs.readFileSync(path.join(__dirname,'../3D Models',folder,base.name)));
        assert.deepEqual(entries['Linked Lamp - Lithophane.stl'],stl);
    }
});
