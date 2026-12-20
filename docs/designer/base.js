// The last eight source triangles are the four featureless side flats.
// Replace only those rectangles. Never remesh the electronics or the two
// end faces (touch mark and USB), even where a feature is almost invisible.
function createLampBase() {
    const cache = new Map();
    function source(hardware) {
        if (hardware !== 'pcb' && hardware !== 'neopixel') throw new Error('Unknown hardware.');
        if (!cache.has(hardware)) {
            const raw = designerBases[hardware];
            const decode = text => Uint8Array.from(atob(text), c => c.charCodeAt(0)).buffer;
            const points = new Float32Array(decode(raw.points));
            const indices = new Uint16Array(decode(raw.indices));
            cache.set(hardware, { points, indices, corners: raw.corners, protectedCount: indices.length-24 });
        }
        return cache.get(hardware);
    }

    function mesh(hardware, d, draft = false) {
        LampDesign.validate(d);
        const original = source(hardware);
        if (d.finish === 'Standard') return original;
        const { protectedCount, corners } = original;
        const nx = draft ? 80 : 160, ny = draft ? 36 : 72;
        const width = 51.885640646054, height = LampDesign.mount.seat;
        const panelVertices = (nx+1)*(ny+1);
        const panelIndices = 3*(2*nx*ny + 2*(nx+ny) + 4);
        const points = new Float32Array(original.points.length + 12*panelVertices);
        const indices = new Uint32Array(protectedCount + 4*panelIndices);
        points.set(original.points);
        indices.set(original.indices.subarray(0,protectedCount));
        let cursor = protectedCount;
        function triangle(a,b,c) {
            indices[cursor++] = a;
            indices[cursor++] = b;
            indices[cursor++] = c;
        }

        // All four reliefs use the same outward-only height field. Keep a
        // flat border, taper to zero at both ends and cap growth per layer.
        const depth = new Float32Array(panelVertices);
        const dz = (height-2)/ny, peak = d.basePeak/100;
        const tau = 2*Math.PI;
        for (let j = 1; j < ny; j++) {
            const v = j/ny;
            const arch = Math.sin(Math.PI/2 * Math.min(v/peak, (1-v)/(1-peak)));
            for (let i = 1; i < nx; i++) {
                const u = i/nx, phase = d.baseCount*tau*u;
                const end = Math.min(1, Math.min(u,1-u)*10);
                let factor = 1;
                if (d.finish === 'Fluted') factor = .61 - .39*Math.cos(phase);
                if (d.finish === 'Ripple') factor = .6 + .4*Math.sin(.45*d.baseCount*tau*v + 1.5*Math.cos(tau*u));
                if (d.finish === 'Diamond') factor = .55 + .45*Math.cos(phase*.5)*Math.cos(.29*d.baseCount*tau*v);
                const k = j*(nx+1)+i;
                const rise = d.baseDepth * factor * arch * Math.sin(Math.PI/2 * end);
                depth[k] = Math.min(rise, depth[k-nx-1] + .9*dz);
            }
        }
        for (let side = 0; side < 4; side++) {
            const [a,b,c,e] = corners.slice(4*side,4*side+4);
            const x = points[3*a], y = points[3*a+1];
            const dx = (points[3*b]-x)/width, dy = (points[3*b+1]-y)/width;
            const start = original.points.length/3 + side*panelVertices;
            for (let j = 0; j <= ny; j++) {
                for (let i = 0; i <= nx; i++) {
                    const k = j*(nx+1)+i, v = start+k;
                    const u = 1 + i*(width-2)/nx;
                    points[3*v] = x + dx*u + dy*depth[k];
                    points[3*v+1] = y + dy*u - dx*depth[k];
                    points[3*v+2] = 1 + j*dz;
                    if (i < nx && j < ny) {
                        triangle(v,v+1,v+nx+2);
                        triangle(v,v+nx+2,v+nx+1);
                    }
                }
            }
            // Fan the inset border back to each original, unsplit CAD edge.
            // Neither neighbouring face needs new points or T-junctions.
            function border(from,to,first,step,count) {
                const middle = first+step*count/2;
                triangle(from,to,middle);
                for (let i = 0; i < count; i++) {
                    const k = first + step*i;
                    triangle(i < count/2 ? from : to, k+step,k);
                }
            }
            border(a,b,start,1,nx);
            border(b,c,start+nx,nx+1,ny);
            border(c,e,start+panelVertices-1,-1,nx);
            border(e,a,start+ny*(nx+1),-nx-1,ny);
        }
        if (cursor !== indices.length) throw new Error('Incomplete base mesh.');
        return { points, indices, protectedCount, panelIndices };
    }

    return { mesh };
}

const LampBase = createLampBase();
