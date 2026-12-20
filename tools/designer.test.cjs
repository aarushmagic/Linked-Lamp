// node --test tools/designer.test.cjs (Node 22.13+)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { inflateRawSync, crc32 } = require('node:zlib');
const Lamp = require('../docs/designer/geometry.js');
const archive = require('../docs/lithophane/archive.js');
const read = file => fs.readFileSync(path.join(__dirname, '../docs', file),'utf8');
const bases = vm.runInNewContext(read('lithophane/bases.js') + '\nstandardBases');
const LampBase = vm.runInNewContext(read('designer/bases.js') + '\n' + read('designer/base.js') +
    '\nLampBase', { atob, LampDesign: Lamp });
const mask = { width: 3, height: 3, aspect: 1, data: Uint8Array.of(255,255,255, 255,0,0, 255,0,0) };
const close = (a,b,tolerance = 1e-5) => assert.ok(Math.abs(a-b) < tolerance, a + ' differs from ' + b);
const extreme = { ...Lamp.defaults, shape: 'Polygon', sides: 4, rounding: 0, twist: -180,
    height: 60, diameter: 80, curve: -12, ribs: 36, ribDepth: 5, waves: 10, waveDepth: 4,
    spirals: 12, turns: -2, texture: 'Diamond', text: 'F', letterSize: 26, position: 30, relief: 1.5 };

test('tilting the designer preview preserves horizontal scale at each zoom level', () => {
    const width = 280;
    let span;
    const ctx = {
        createImageData: (w,h) => ({ width:w, height:h, data:new Uint8ClampedArray(4*w*h) }),
        putImageData({data}) {
            // Measure the model before the contact shadow is added.
            let left = width, right = 0;
            for (let i = 0; i < data.length/4; i++) {
                if (!data[4*i+3]) continue;
                left = Math.min(left,i%width);
                right = Math.max(right,i%width);
            }
            span = right-left+1;
        },
        save() {}, restore() {}, translate() {}, scale() {}, fillRect() {},
        createRadialGradient: () => ({ addColorStop() {} })
    };
    const renderer = vm.runInNewContext(read('designer/preview.js') + '\nlampRenderer', { LampDesign: Lamp });
    const draw = renderer({ width, height:width, getContext: () => ctx });
    const model = Lamp.mesh(Lamp.defaults,null,true);
    const base = LampBase.mesh('pcb',Lamp.defaults,true);
    for (const view of ['assembly','diffuser','base']) {
        const measure = (pitch,zoom) => {
            draw(model,{ view,base,yaw:.34,pitch,zoom,lit:true });
            return span;
        };
        const normal = measure(0,1);
        assert.ok(normal > 0);
        for (const zoom of [.8,1]) {
            for (const pitch of [-Math.PI/2,-.6,0,.4,1,Math.PI/2]) {
                // Allow a pixel at each edge for rasterization.
                close(measure(pitch,zoom),normal*zoom,2.01);
            }
        }
    }
});

test('settings can round-trip without accepting extra mount controls, invalid hardware or bad values', () => {
    const saved = Lamp.project('neopixel',extreme);
    assert.deepEqual(Lamp.readProject(JSON.stringify(saved)),saved);
    for (const patch of [{ height: NaN },{ twist: '0' },{ diameter: Infinity },{ shape: 'Sphere' },
        { sides: 4.1 },{ position: -1 },{ ribs: 37 },{ ribDepth: .56 },{ inner: 0 },{ texture: 'file' },
        { text: 'script\n' },{ text: '01234567890' },{ text: '🦊' }]) {
        assert.throws(() => Lamp.mesh({ ...Lamp.defaults, ...patch }));
    }
    assert.throws(() => Lamp.project('prototype', Lamp.defaults));
    assert.throws(() => Lamp.readProject('{"version":0}'));
    assert.throws(() => Lamp.mesh(extreme),/Lettering/);
});

test('both current STEP pairs match the locked hex and have positive clearance', () => {
    for (const [id, folder] of [['pcb','PCB Lamp - 100mm Hexagon'], ['neopixel','Neopixel Lamp - 67mm Ring']]) {
        const dir = path.join(__dirname,'../3D Models',folder);
        const file = bases[id].name;
        const base = fs.readFileSync(path.join(dir,file));
        const diffuser = fs.readFileSync(path.join(dir,fs.readdirSync(dir).find(name => name.endsWith('3in Diffuser.step'))),'utf8');
        assert.deepEqual(inflateRawSync(Buffer.from(bases[id].data,'base64')),base);
        const pcb = id === 'pcb';
        for (const z of ['28.242','31.242']) {
            const scale = pcb ? .001 : 1;
            const x = pcb ? '0.044234282891114' : '44.234282891114';
            const zString = pcb ? '0.0'+z.replace('.','') : z;
            assert.ok(base.toString().split('\n').some(line => line.includes(x) && line.includes(zString)));
            close(Number(x)/scale,Lamp.mount.lip);
        }
        for (const flat of [Lamp.mount.inner, Lamp.mount.outer]) {
            assert.ok(diffuser.includes((flat/1000).toFixed(16)));
        }
    }
    close(Lamp.mount.inner-Lamp.mount.lip,.266977);
});

function verifySocket(model) {
    const { points: p, inside, n } = model;
    assert.equal(n%12,0);
    for (const [offset,flat] of [[0,44.9012596571347],[inside,44.5012596571347]]) {
        for (let i = 0; i < n; i++) {
            const k = (offset+i)*3;
            const x = Math.abs(p[k]), y = Math.abs(p[k+1]);
            close(Math.max(x,(x+y*Math.sqrt(3))/2),flat);
            if (i%(n/6) === n/12) close(Math.hypot(x,y),flat*2/Math.sqrt(3));
            assert.equal(p[k+2],0);
            assert.equal(p[k+3*n+2],4);
            assert.equal(p[k],p[k+3*n]);
            assert.equal(p[k+1],p[k+3*n+1]);
        }
    }
}

test('every preset and combined extremes preserve both socket rings and the open cavity', () => {
    const designs = [...Object.values(Lamp.presets).map(preset => ({ ...Lamp.defaults, ...preset })),
        extreme, { ...extreme, height: 180, diameter: 150, curve: 16, twist: 180, sides: 16,
            position: 70, turns: 2, rounding: 100, texture: 'Linen' }];
    for (const d of designs) {
        const model = Lamp.mesh(d,mask);
        verifySocket(model);
        const { points: p, inside, top } = model;
        for (let i = 0; i < top-inside; i++) {
            const a = i*3, b = (inside+i)*3;
            const outer = Math.hypot(p[a],p[a+1]), inner = Math.hypot(p[b],p[b+1]);
            if (!(inner > 0 && outer-inner >= .39999 && p[a+2] === p[b+2])) assert.fail('Shell overlap');
        }
        assert.ok(Lamp.stl(model).length > 84);
    }
    const changed = Lamp.mesh(Lamp.defaults);
    changed.points[0] = 50;
    assert.throws(() => Lamp.stl(changed), /socket/);
    const inverted = Lamp.mesh(extreme,mask,true);
    inverted.indices[0] = inverted.indices[1];
    assert.throws(() => Lamp.stl(inverted), /Mesh/);
});

test('the Helix and spiral patterns start just above the fit band in preview and print', () => {
    for (const draft of [true,false]) {
        for (const d of [Lamp.defaults, { ...Lamp.defaults, ribs:0, spirals:4 }]) {
            const model = Lamp.mesh(d,null,draft);
            verifySocket(model);
            const { points, n } = model;
            // Measure each repeating feature independently of the twist angle.
            function amplitude(z, repeats) {
                const dz = points[6*n+2] - Lamp.mount.band;
                const row = 1 + Math.round((z-Lamp.mount.band)/dz);
                let x = 0, y = 0;
                for (let i = 0; i < n; i++) {
                    const k = 3*(row*n+i);
                    const radius = Math.hypot(points[k],points[k+1]);
                    const phase = 2*Math.PI*repeats*i/n;
                    x += radius*Math.cos(phase);
                    y += radius*Math.sin(phase);
                }
                return 2*Math.hypot(x,y)/n;
            }
            const count = d.ribs || d.spirals;
            assert.ok(amplitude(10,count) > .8*amplitude(60,count));
            assert.ok(amplitude(17,6) < .1, 'Hex creases should fade by the lower shoulder');
        }
    }
});

test('shape and pattern controls change the mesh, with symmetry on an undecorated cylinder', () => {
    const make = patch => Lamp.mesh({ ...Lamp.defaults, ...Lamp.presets.Plain, ...patch },null,true).points;
    const reference = make({});
    assert.deepEqual(make({twist:135}), reference);
    assert.notDeepEqual(make({twist:135, ribs:24}), make({ribs:24}));
    assert.notDeepEqual(make({spirals:4, turns:-1}), make({spirals:4, turns:1}));
    assert.notDeepEqual(make({shape:'Polygon',sides:4}), make({shape:'Polygon',sides:8}));
    for (const patch of [{shape:'Polygon'}, {rounding:70}, {waves:3}, {ribs:24},
        {spirals:6}, {curve:12}, ...Lamp.textures.slice(1).map(texture => ({ texture }))]) {
        assert.notDeepEqual(make(patch),reference);
    }
});

test('a raised letter faces the touch mark, reads left to right and leaves the inside untouched', () => {
    const d = { ...Lamp.defaults, ...Lamp.presets.Plain, text: 'F' };
    const { n, points, inside } = Lamp.mesh(d,mask);
    const blank = Lamp.mesh(d,{...mask,data:new Uint8Array(9)});
    assert.deepEqual(points.subarray(inside*3),blank.points.subarray(inside*3));
    const relief = (x,y) => {
        const col = n/2 + Math.round(x / 50 * n/(2*Math.PI));
        const rows = inside/n-3;
        const row = 1+Math.round((d.height/2+y-4)/(d.height-5)*rows);
        const k = (col+row*n)*3;
        assert.ok(points[k] < 0);
        return Math.hypot(points[k],points[k+1]) - 50;
    };
    close(relief(-6,-6),1);
    close(relief(6,-6),0);
    close(relief(6,6),1);
});

// Independent readback of binary STL. Weld only identical serialized
// coordinates. Every oriented half-edge needs exactly one opposite.
function inspectSTL(bytes,height,base) {
    const data = Buffer.from(bytes.buffer,bytes.byteOffset,bytes.byteLength);
    const count = data.readUInt32LE(80);
    assert.equal(data.length,84+count*50);
    const vertices = new Map(), edges = new Map();
    let volume = 0, rimArea = 0, bedArea = 0, min = Infinity, max = -Infinity;
    function point(offset) {
        const key = data.toString('latin1',offset,offset+12);
        let vertex = vertices.get(key);
        if (!vertex) {
            vertex = [data.readFloatLE(offset), data.readFloatLE(offset+4), data.readFloatLE(offset+8), vertices.size];
            vertices.set(key,vertex);
        }
        return vertex;
    }
    function edge(a,b) {
        const key = Math.min(a,b)*count + Math.max(a,b);
        const bit = a < b ? 1 : 2;
        const previous = edges.get(key) || 0;
        if (a === b || (previous & bit)) assert.fail('Repeated or collapsed edge');
        edges.set(key,previous | bit);
    }
    for (let i = 84; i < data.length; i += 50) {
        const a = point(i+12), b = point(i+24), c = point(i+36);
        edge(a[3],b[3]);
        edge(b[3],c[3]);
        edge(c[3],a[3]);
        const ux = b[0]-a[0], uy = b[1]-a[1], uz = b[2]-a[2];
        const vx = c[0]-a[0], vy = c[1]-a[1], vz = c[2]-a[2];
        const x = uy*vz-uz*vy, y = uz*vx-ux*vz, z = ux*vy-uy*vx;
        const length = Math.hypot(x,y,z);
        const dot = x*data.readFloatLE(i) + y*data.readFloatLE(i+4) + z*data.readFloatLE(i+8);
        if (!(length > 1e-8 && dot/length > .99999)) assert.fail('Invalid facet normal');
        volume += (x*a[0]+y*a[1]+z*a[2])/6;
        const low = Math.min(a[2],b[2],c[2]), high = Math.max(a[2],b[2],c[2]);
        min = Math.min(low,min);
        max = Math.max(high,max);
        if (base) {
            if ((i-84)/50 >= base.protectedCount/3) {
                if (!(low >= 0 && high <= 31.24201 && z/length >= -Math.SQRT1_2)) assert.fail('Unsafe base panel');
            }
            continue;
        }
        if (high === 0) bedArea -= z/2;
        else if (z/length < -Math.SQRT1_2) assert.fail('Overhang exceeds 45 degrees');
        if (low === height) rimArea += z/2;
        else if (high > height-4) {
            assert.equal(low,height-4);
            close(z,0);
            for (const [x,y] of [a,b,c]) {
                const flat = Math.max(Math.abs(x),(Math.abs(x)+Math.sqrt(3)*Math.abs(y))/2);
                close(flat,flat > 44.7 ? 44.9012596571347 : 44.5012596571347);
            }
        }
    }
    for (const pair of edges.values()) if (pair !== 3) assert.fail('Unpaired edge');
    // The USB opening and the centre of the test ring each form a tunnel.
    assert.equal(vertices.size - edges.size + count, base || height === Lamp.mount.band ? 0 : 2);
    assert.ok(volume > 0);
    if (!base) {
        assert.ok(bedArea > 0);
        close(rimArea,2*Math.sqrt(3)*(Lamp.mount.outer**2-Lamp.mount.inner**2),.01);
    }
    assert.equal(min,0);
    close(max,height);
}

test('serialized STL is manifold, outward wound, flat on the bed and below the slope limit', () => {
    for (const design of [Lamp.defaults,extreme]) inspectSTL(Lamp.stl(Lamp.mesh(design,mask)),design.height);
});

test('test ring reproduces the exact two flats and contains only the 4 mm band', () => {
    const ring = Lamp.fitRing();
    inspectSTL(ring,4);
    const data = Buffer.from(ring.buffer);
    let volume = 0;
    for (let i = 84; i < data.length; i += 50) {
        const vertices = [i+12,i+24,i+36].map(offset => {
            const x = data.readFloatLE(offset), y = data.readFloatLE(offset+4), z = data.readFloatLE(offset+8);
            const r = Math.hypot(x,y)*Math.sqrt(3)/2;
            close(r,r > 44.7 ? Lamp.mount.outer : Lamp.mount.inner);
            return [x,y,z];
        });
        const [a,b,c] = vertices;
        if (a[2] === 4 && b[2] === 4 && c[2] === 4) {
            volume += 2*((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]));
        }
    }
    close(volume,8*Math.sqrt(3)*(Lamp.mount.outer**2-Lamp.mount.inner**2),.01);
});

test('only four exterior rectangles change, with identical protected triangles at every height', () => {
    for (const hardware of ['pcb','neopixel']) {
        const original = LampBase.mesh(hardware, Lamp.defaults);
        const standard = Lamp.baseSTL(original);
        const { points, indices, protectedCount } = original;
        assert.equal(indices.length-protectedCount,24);
        const lip = [];
        for (let k = 0; k < points.length; k += 3) {
            if (points[k+2] > 31.24201) lip.push(Math.abs(points[k]));
        }
        close(Math.max(...lip), Lamp.mount.lip);
        for (let i = protectedCount; i < indices.length; i++) {
            const offset = 3*indices[i];
            close(Math.abs(points[offset+1]) + Math.abs(points[offset])/Math.sqrt(3),51.885640646054);
            assert.ok(Math.abs(points[offset+1]) > 25);
            close(points[offset+2],points[offset+2] < 1 ? 0 : 31.242);
        }
        for (const finish of Lamp.finishes.slice(1)) {
            const model = LampBase.mesh(hardware, { ...Lamp.defaults, finish, baseDepth: 6, baseCount: 16,
                basePeak: finish === 'Diamond' ? 75 : 25 });
            const custom = Lamp.baseSTL(model);
            const end = 84 + protectedCount/3*50;
            assert.deepEqual(custom.subarray(84,end), standard.subarray(84,end));
            let maxDepth = 0;
            for (let i = points.length; i < model.points.length; i += 3) {
                const x = Math.abs(model.points[i]), y = Math.abs(model.points[i+1]);
                const z = model.points[i+2];
                const depth = (x+Math.sqrt(3)*y)/2 - 44.934282891114;
                if (!(depth >= -.00001 && depth <= 6.00001 && z >= 1 && z <= 30.24201 && y > 25)) {
                    assert.fail('Base decoration left the allowed area');
                }
                maxDepth = Math.max(maxDepth,depth);
            }
            assert.ok(maxDepth > 2);
            inspectSTL(custom,34.242,model);
        }
    }
});

function extract(bytes) {
    const files = {};
    let at = 0;
    while (bytes.readUInt32LE(at) === 0x04034b50) {
        const start = at+30+bytes.readUInt16LE(at+26), end = start+bytes.readUInt32LE(at+18);
        const name = bytes.toString('utf8',at+30,start);
        const content = bytes.subarray(start,end);
        files[name] = bytes.readUInt16LE(at+8) === 8 ? inflateRawSync(content) : content;
        assert.equal(files[name].length,bytes.readUInt32LE(at+22));
        assert.equal(crc32(files[name]),bytes.readUInt32LE(at+14));
        at = end;
    }
    assert.equal(at,bytes.readUInt32LE(bytes.length-6));
    assert.equal(bytes.readUInt16LE(bytes.length-12),4);
    return files;
}

test('ZIP and standalone paths agree, pair each original STEP, and save editable settings', async () => {
    const design = { ...Lamp.defaults, height: 60 };
    for (const hardware of ['pcb','neopixel']) {
        const base = bases[hardware];
        const project = Lamp.project(hardware,design);
        const enclosureArchive = hardware === 'pcb' ? archive.enclosureArchive :
            vm.runInNewContext(read('lithophane/archive.js') + '\nenclosureArchive', { Blob, TextEncoder, atob });
        const print = vm.runInNewContext(read('designer/print.js') + '\nprintDesign',
            { Blob, TextEncoder, LampDesign: Lamp, standardBases: bases, enclosureArchive });
        const zip = await print({ project });
        const files = extract(Buffer.from(await zip.arrayBuffer()));
        assert.deepEqual(Object.keys(files),[base.name,'Diffuser.stl','Printing.txt','Design.json']);
        assert.deepEqual(files[base.name],inflateRawSync(Buffer.from(base.data,'base64')));
        assert.ok(files['Printing.txt'].toString().includes(base.name));
        assert.deepEqual(Lamp.readProject(files['Design.json'].toString()),project);
        const standalone = await print({ project, standalone: true });
        assert.deepEqual(Buffer.from(await standalone.arrayBuffer()),files['Diffuser.stl']);
    }
});

test('custom base ZIP has one printable base and uses the selected electronics', async () => {
    const print = vm.runInNewContext(read('designer/print.js') + '\nprintDesign',
        { Blob, TextEncoder, LampDesign: Lamp, LampBase, enclosureArchive: archive.enclosureArchive });
    for (const hardware of ['pcb','neopixel']) {
        const project = Lamp.project(hardware,{ ...Lamp.defaults, height: 60, finish: 'Fluted' });
        const zip = await print({project});
        const files = extract(Buffer.from(await zip.arrayBuffer()));
        const name = hardware === 'pcb' ? 'Base - PCB M2.5.stl' : 'Base - NeoPixel Spokes.stl';
        assert.deepEqual(Object.keys(files),[name,'Diffuser.stl','Printing.txt','Design.json']);
        const standalone = await print({project,baseOnly:true});
        assert.deepEqual(files[name],Buffer.from(await standalone.arrayBuffer()));
        assert.deepEqual(files[name],Buffer.from(Lamp.baseSTL(LampBase.mesh(hardware,project.design))));
        assert.deepEqual(Lamp.readProject(files['Design.json'].toString()),project);
    }
});

test('the static page can build its export worker without network access or imports', async () => {
    const page = read('designer.html');
    assert.match(page, /connect-src 'none'/);
    assert.match(page, /worker-src blob:/);
    const scripts = Array.from(page.matchAll(/<script src="([^"]+)"/g), match => match[1]);
    const sources = scripts.filter(name => !['site.js','designer/editor.js','designer/preview.js'].includes(name));
    const loaded = vm.runInNewContext(sources.map(read).join('\n') +
        '\n;({ source: printWorkerSource(), standardBases, designerBases })');
    // Give the worker only in-memory inputs and browser primitives. Neither
    // importScripts nor fetch is available in this context.
    let result;
    const worker = { atob, Blob, TextEncoder, postMessage: value => { result = value; } };
    worker.self = worker;
    vm.runInNewContext(loaded.source,worker);
    const project = Lamp.project('neopixel',{ ...Lamp.defaults, height: 60, finish: 'Ripple', text: 'LOCAL' });
    await worker.onmessage({ data: {
        request: { project, mask }, standardBases: loaded.standardBases, designerBases: loaded.designerBases
    } });
    assert.ok(result.blob, result.error);
    const contents = extract(Buffer.from(await result.blob.arrayBuffer()));
    assert.deepEqual(Lamp.readProject(contents['Design.json'].toString()),project);
    assert.deepEqual(contents['Base - NeoPixel Spokes.stl'],
        Buffer.from(Lamp.baseSTL(LampBase.mesh(project.hardware,project.design))));
    assert.deepEqual(contents['Diffuser.stl'],Buffer.from(Lamp.stl(Lamp.mesh(project.design,mask))));
});
