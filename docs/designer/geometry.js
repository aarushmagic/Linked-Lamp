// All lengths in mm. Assembly +Z points up from the Standard shoulder.
// No user setting controls the origin, insertion depth or either socket flat.
function createLampDesign() {
    const mount = Object.freeze({
        inner: 44.5012596571347, outer: 44.9012596571347, lip: 44.234282891114,
        band: 4, seat: 31.242, cap: 1
    });
    // [minimum, maximum, step, unit]
    const limits = {
        height: [60, 180, 1, 'mm'], diameter: [80, 150, 1, 'mm'],
        sides: [4, 16, 1], twist: [-180, 180, 1, '°'],
        curve: [-12, 16, 1, 'mm'], rounding: [0, 100, 1, '%'],
        ribs: [0, 36, 1], ribDepth: [.5, 5, .1, 'mm'],
        spirals: [0, 12, 1], turns: [-2, 2, .1, 'turns'],
        waves: [0, 10, 1], waveDepth: [.5, 4, .1, 'mm'],
        letterSize: [10, 26, 1, 'mm'], position: [30, 70, 1, '%'],
        relief: [.5, 1.5, .1, 'mm'], baseDepth: [.5, 6, .1, 'mm'],
        baseCount: [3, 16, 1], basePeak: [25, 75, 1, '%']
    };
    const textures = ['Smooth', 'Linen', 'Diamond', 'Dimples'];
    const finishes = ['Standard', 'Smooth', 'Fluted', 'Ripple', 'Diamond'];
    const defaults = Object.freeze({
        shape: 'Cylinder', height: 124, diameter: 106, sides: 6, twist: 135, curve: 5,
        rounding: 45, ribs: 24, ribDepth: 3, spirals: 0, turns: 1, waves: 0,
        waveDepth: 2, texture: 'Smooth', text: '', letterSize: 18, position: 50, relief: 1,
        finish: 'Standard', baseDepth: 3.5, baseCount: 9, basePeak: 40
    });
    const presets = {
        Helix: {}, Prism: { shape: 'Polygon', diameter: 120, twist: -52, curve: -4, ribs: 0, rounding: 8 },
        Ripple: { height: 96, diameter: 112, curve: 4, ribs: 0, twist: 0, waves: 6, waveDepth: 2.8 },
        Flute: { height: 148, diameter: 95, curve: -8, ribs: 18, twist: 0, ribDepth: 4 },
        Bloom: { height: 96, diameter: 94, curve: 15, ribs: 10, ribDepth: 5, twist: 35, rounding: 95 },
        Plain: { height: 110, diameter: 100, twist: 0, curve: 0, ribs: 0, rounding: 0 }
    };

    function validNumber(key, value) {
        const [min, max, step] = limits[key];
        return Number.isFinite(value) && value >= min && value <= max &&
            Math.abs(Math.round(value / step) * step - value) < 1e-7;
    }

    function validate(design) {
        if (!design || Object.keys(design).length !== Object.keys(defaults).length ||
            !['Cylinder', 'Polygon'].includes(design.shape) || !textures.includes(design.texture) ||
            !finishes.includes(design.finish) ||
            typeof design.text !== 'string' || !/^[ -~]{0,10}$/.test(design.text) ||
            !Object.keys(limits).every(key => validNumber(key, design[key]))) {
            throw new Error('Invalid lamp settings. Use a Design.json file from this editor.');
        }
    }

    function project(hardware, design) {
        validate(design);
        if (hardware !== 'neopixel' && hardware !== 'pcb') throw new Error('Unknown lamp base.');
        return { version: 1, hardware, design };
    }

    function readProject(json) {
        const data = JSON.parse(json);
        if (data?.version !== 1) throw new Error('Unsupported design version.');
        return project(data.hardware, data.design);
    }

    const tau = Math.PI * 2;
    const clamp = x => Math.max(0, Math.min(1, x));
    const smooth = x => clamp(x) ** 2 * (3 - 2 * clamp(x));

    // Intersect the ray with a flat or the tangent arc around the nearest
    // corner of a smaller polygon. At full rounding this becomes a circle.
    function polygon(angle, sides, radius, round) {
        const a = Math.PI / sides;
        const phi = Math.abs(angle - Math.round(angle / (2*a)) * 2*a);
        const center = radius * (1 - round), fillet = radius * round;
        const flat = center * Math.cos(a) + fillet;
        if (flat * Math.tan(phi) <= center * Math.sin(a)) return flat / Math.cos(phi);
        const offset = center * Math.sin(a - phi);
        return center * Math.cos(a - phi) + Math.sqrt(Math.max(0, fillet**2 - offset**2));
    }

    function texture(name, angle, z) {
        if (name === 'Smooth') return 0;
        const u = 32 * angle, v = z * tau / 8;
        if (name === 'Diamond') return .85 * Math.abs(Math.sin(u + v) * Math.sin(u - v));
        if (name === 'Linen') return .22 * (2 + Math.cos(2*u + Math.sin(v)) + Math.cos(2*v + Math.sin(u)));
        return -.85 * Math.max(0, Math.cos(u) * Math.cos(v)) ** 2;
    }

    // The mask's x axis runs to the viewer's right looking toward the
    // touch mark (−X). The mask's y axis runs down the assembled lamp.
    function lettering(d, mask) {
        if (!d.text.trim()) return null;
        if (!mask || !(mask.aspect > 0) || mask.data?.length !== mask.width * mask.height) {
            throw new Error('Lettering is unavailable. Try reloading the editor.');
        }
        const radius = d.diameter / 2;
        const width = Math.min(radius * 1.75, mask.aspect * d.letterSize);
        const height = width / mask.aspect;
        // Leave room for the ramps at both ends on short lamps.
        const center = Math.min(d.height-mount.cap-height/2-3,
            Math.max(mount.band+height/2+3, d.height*d.position/100));
        return { ...mask, heightPx: mask.height, arc: width / radius, height, center };
    }

    function sample(mark, angle, z, da, dz) {
        const u = (angle - Math.PI) / mark.arc + .5, v = (mark.center - z) / mark.height + .5;
        const du = da/mark.arc, dv = dz/mark.height;
        if (u < -du || u > 1+du || v < -dv || v > 1+dv) return 0;
        // Average over the cell to keep thin strokes between rays visible.
        let sum = 0;
        for (let j = -2; j <= 2; j++) {
            const y = Math.floor((v + j*dv/5)*mark.heightPx);
            if (y < 0 || y >= mark.heightPx) continue;
            for (let i = -2; i <= 2; i++) {
                const x = Math.floor((u + i*du/5)*mark.width);
                if (x >= 0 && x < mark.width) sum += mark.data[y*mark.width+x];
            }
        }
        return sum / (255*25);
    }

    // The min and max envelopes of cones give the tightest two profiles
    // bounding the target at a prescribed slope. Averaging avoids a bias
    // toward either narrow valleys or tall ridges. Preserve the socket anchor.
    function limitProfile(values, last, step, low, high) {
        const start = values[1];
        low[1] = high[1] = start;
        for (let j = 2; j <= last; j++) {
            const reach = (j-1)*step;
            const v = Math.min(start + reach, Math.max(start - reach, values[j]));
            low[j] = Math.min(v, low[j-1] + step);
            high[j] = Math.max(v, high[j-1] - step);
        }
        let change = 0;
        for (let j = last; j >= 2; j--) {
            if (j < last) {
                low[j] = Math.min(low[j], low[j+1] + step);
                high[j] = Math.max(high[j], high[j+1] - step);
            }
            const adjusted = (low[j] + high[j]) / 2;
            change = Math.max(change, Math.abs(adjusted - values[j]));
            values[j] = adjusted;
        }
        return change;
    }

    function mesh(d, mask, draft = false) {
        validate(d);
        const mark = lettering(d, mask);
        const n = (mark ? 720 : 384) / (draft ? 2 : 1);
        const span = d.height - mount.band - mount.cap;
        const last = 1 + Math.ceil(span / ((mark ? .42 : .65) * (draft ? 2 : 1)));
        const dz = span / (last - 1), da = tau / n;
        const outer = new Float64Array(n * (last + 2)), inner = new Float64Array(n * (last + 1));
        const r = new Float64Array(last+1), low = r.slice(), high = r.slice();
        const round = d.rounding / 100, bevel = 6 * round;
        const transition = Math.min(span * .55, Math.max(24, Math.abs(d.diameter/2 - 46) * 1.8 + 20));
        const corner = mount.outer / Math.cos(Math.PI/6);
        const neck = (corner + mount.outer)/2;
        // Separate the average lift from the ridges so the pattern can
        // start right above the socket without making a step in the wall.
        const ribLift = d.ribs ? d.ribDepth/2 : 0;
        const spiralLift = d.spirals ? 2.4 * 5/16 : 0; // mean of the cubed cosine lobe
        const roundNeck = d.shape === 'Cylinder' && (d.ribs || d.spirals);
        let adjustment = 0;
        for (let i = 0; i < n; i++) {
            const a = da*i;
            const hex = 1 / Math.cos(a - Math.round(i*6/n) * tau/6);
            outer[i] = outer[n+i] = r[1] = mount.outer * hex;
            inner[i] = inner[n+i] = mount.inner * hex;
            for (let j = 2; j <= last; j++) {
                const rise = (j-1)*dz, z = mount.band + rise, t = rise/span;
                const angle = a - d.twist * tau/360 * t;
                const radius = d.diameter/2 + d.curve * Math.sin(Math.PI*t);
                let body = d.shape === 'Polygon' ? polygon(angle, d.sides, radius, round) : radius;
                if (bevel) body -= .65 * bevel * (1 - clamp((span-rise) / bevel)) ** 2;
                const blend = smooth(rise / transition);
                let shoulder = r[1];
                if (roundNeck) {
                    // Round away the six sharp creases before the longer
                    // diameter transition finishes. Both socket rings stay fixed.
                    const rounding = smooth(rise / 12);
                    shoulder = rise >= 12 ? neck : polygon(a, 6, corner + (neck-corner)*rounding, rounding);
                }
                let ridges = ribLift * Math.cos(d.ribs*angle);
                if (d.spirals) ridges += 2.4 * (.5 + .5 * Math.cos(d.spirals*(a - tau*d.turns*t))) ** 3 - spiralLift;
                let detail = texture(d.texture, angle, z) + ribLift + spiralLift;
                if (d.waves) detail += d.waveDepth * Math.sin(tau*d.waves*t + .8*Math.sin(4*a));
                let pattern = detail*blend + ridges*smooth(rise / 6);
                if (mark) {
                    const edge = Math.max((Math.abs(a-Math.PI) - mark.arc/2)*radius,
                        Math.abs(z-mark.center) - mark.height/2);
                    pattern *= smooth((edge-1)/8);
                }
                r[j] = shoulder + (body - shoulder)*blend + pattern;
            }
            adjustment = Math.max(adjustment, limitProfile(r, last, .84*dz, low, high));
            for (let j = 2; j <= last; j++) {
                // Keep a solid backing under the entire inscription.
                const k = j*n+i;
                inner[k] = r[j] - .9;
                outer[k] = r[j] + (mark ? d.relief * sample(mark, a, mount.band + (j-1)*dz, da, dz) : 0);
            }
            if (mark) {
                // Spread the foot of a sharp letter instead of shaving off its peak.
                for (let j = 2; j <= last; j++) {
                    const k = j*n+i;
                    outer[k] = Math.min(r[1] + .93*dz*(j-1), Math.max(outer[k], outer[k-n] - .93*dz));
                }
                for (let j = last-1; j >= 2; j--) {
                    const k = j*n+i;
                    outer[k] = Math.max(outer[k], outer[k+n] - .93*dz);
                }
            }
            outer[(last+1)*n+i] = outer[last*n+i];
        }

        // Broaden the backing on sharp flutes. Limit angular changes of the
        // inner surface in both directions, including across the seam.
        const growth = Math.exp(1.1*da);
        for (let j = 2; j <= last; j++) {
            const row = j*n;
            for (let k = 0; k < 2*n; k++) {
                const i = k%n;
                inner[row+i] = Math.min(inner[row+i], inner[row+(i+n-1)%n]*growth);
            }
            for (let k = 2*n-1; k >= 0; k--) {
                const i = k%n;
                inner[row+i] = Math.min(inner[row+i], inner[row+(i+1)%n]*growth);
            }
            for (let k = row; k < row+n; k++) {
                const prev = inner[k-n];
                inner[k] = Math.max(prev - .94*dz, Math.min(prev + .94*dz, inner[k]));
            }
        }

        const inside = outer.length, top = inside + inner.length;
        const points = new Float32Array((top+2)*3);
        const min = [Infinity, Infinity], max = [-Infinity, -Infinity];
        let radius = 0;
        function vertex(k, x, y, z) {
            points[3*k] = x;
            points[3*k+1] = y;
            points[3*k+2] = z;
        }
        for (let i = 0; i < n; i++) {
            const x = Math.cos(i*da), y = Math.sin(i*da);
            for (let j = 0; j <= last+1; j++) {
                const k = n*j+i;
                const z = !j ? 0 : j > last ? d.height : mount.band + (j-1)*dz;
                const a = outer[k]*x, b = outer[k]*y;
                vertex(k, a, b, z);
                min[0] = Math.min(min[0],a);
                min[1] = Math.min(min[1],b);
                max[0] = Math.max(max[0],a);
                max[1] = Math.max(max[1],b);
                radius = Math.max(radius,outer[k]);
                if (j > last) continue;
                if (!(inner[k] > 0 && outer[k]-inner[k] >= .39999)) throw new Error('Invalid wall thickness.');
                vertex(inside+k, inner[k]*x, inner[k]*y, z);
            }
        }
        vertex(top, 0, 0, d.height);
        vertex(top+1, 0, 0, d.height-mount.cap);
        const indices = new Uint32Array(3*n*(4*last+6));
        let cursor = 0;
        function triangle(a,b,c) {
            indices[cursor++] = a;
            indices[cursor++] = b;
            indices[cursor++] = c;
        }
        for (let j = 0; j <= last; j++) {
            for (let i = 0; i < n; i++) {
                const a = j*n+i, b = j*n+(i+1)%n;
                triangle(a,b,b+n);
                triangle(a,b+n,a+n);
                if (j === last) {
                    triangle(top,a+n,b+n);
                    triangle(top+1,inside+b,inside+a);
                } else {
                    triangle(inside+a,inside+b+n,inside+b);
                    triangle(inside+a,inside+a+n,inside+b+n);
                }
                if (!j) {
                    triangle(a,inside+b,b);
                    triangle(a,inside+a,inside+b);
                }
            }
        }
        if (cursor !== indices.length) throw new Error('Incomplete mesh.');
        const size = [max[0]-min[0], max[1]-min[1], d.height];
        return { points, indices, n, inside, top, size, radius, adjustment };
    }

    function stl(model) {
        const { points: p, n, inside } = model;
        for (const start of [0,inside]) {
            const flat = start ? mount.inner : mount.outer;
            for (let i = 0; i < 2*n; i++) {
                const k = 3*(start+i), x = Math.abs(p[k]), y = Math.abs(p[k+1]);
                const apothem = Math.max(x, (x + y*Math.sqrt(3))/2);
                if (Math.abs(apothem-flat) > 1e-5 || p[k+2] !== (i < n ? 0 : mount.band)) {
                    throw new Error('The socket does not match the Standard base.');
                }
            }
        }
        return serialize(model, 'closed end down');
    }

    // A small, open-ended test print reproduces just the mating band.
    function fitRing() {
        const points = [], indices = [];
        for (const z of [0,mount.band]) {
            for (const flat of [mount.outer,mount.inner]) {
                for (let i = 0; i < 6; i++) {
                    const angle = Math.PI*(i+.5)/3;
                    const radius = 2*flat/Math.sqrt(3);
                    points.push(radius*Math.cos(angle), radius*Math.sin(angle), z);
                }
            }
        }
        function quad(a,b,c,d) {
            indices.push(a,b,c,a,c,d);
        }
        for (let i = 0; i < 6; i++) {
            const j = (i+1)%6;
            quad(i,j,j+12,i+12);
            quad(j+6,i+6,i+18,j+18);
            quad(j,i,i+6,j+6);
            quad(i+12,j+12,j+18,i+18);
        }
        return serialize({ points: Float32Array.from(points), indices }, 'socket fit test');
    }

    function serialize({ points: p, indices, inside, top, size, protectedCount, panelIndices }, orientation) {
        const shade = orientation === 'closed end down';
        const data = new Uint8Array(84 + indices.length/3*50);
        data.set(new TextEncoder().encode('Linked Lamp | mm | ' + orientation));
        const view = new DataView(data.buffer);
        view.setUint32(80, indices.length/3, true);
        let offset = 84;
        function write(x,y,z) {
            view.setFloat32(offset,x,true);
            view.setFloat32(offset+4,y,true);
            view.setFloat32(offset+8,z,true);
            offset += 12;
        }
        for (let i = 0; i < indices.length; i += 3) {
            const a = 3*indices[i], b = 3*indices[i+1], c = 3*indices[i+2];
            const ux = p[b]-p[a], uy = p[b+1]-p[a+1], uz = p[b+2]-p[a+2];
            const vx = p[c]-p[a], vy = p[c+1]-p[a+1], vz = p[c+2]-p[a+2];
            const x = uy*vz-uz*vy, y = uz*vx-ux*vz, z = ux*vy-uy*vx;
            const length = Math.sqrt(x*x + y*y + z*z);
            const horizontal = !uz && !vz;
            const outward = x*p[a] + y*p[a+1];
            let correct;
            if (shade) {
                correct = horizontal ? (indices[i] === top ? z > 0 : z < 0)
                    : (indices[i] < inside ? outward > 0 : outward < 0) && z/length <= Math.SQRT1_2;
            } else {
                // The original port bridge and mounts retain their CAD overhangs.
                const panel = Math.floor((i-protectedCount)/panelIndices);
                const dot = (panel === 0 || panel === 3 ? x : -x) + (panel < 2 ? y : -y)*Math.sqrt(3);
                correct = !panelIndices || i < protectedCount || (dot > 0 && z/length >= -Math.SQRT1_2);
            }
            if (!Number.isFinite(length) || length < 1e-8 || !correct) {
                throw new Error('Mesh check failed. Reduce twist or pattern depth and try again.');
            }
            if (shade) {
                // Rotate about X, including the normal. Crown is on the build plate.
                write(x/length,-y/length,-z/length);
                write(p[a],-p[a+1],size[2]-p[a+2]);
                write(p[b],-p[b+1],size[2]-p[b+2]);
                write(p[c],-p[c+1],size[2]-p[c+2]);
            } else {
                write(x/length,y/length,z/length);
                write(p[a],p[a+1],p[a+2]);
                write(p[b],p[b+1],p[b+2]);
                write(p[c],p[c+1],p[c+2]);
            }
            offset += 2;
        }
        return data;
    }

    return { mount, limits, defaults, presets, textures, finishes, validNumber, validate, project,
        readProject, mesh, stl, fitRing, baseSTL: model => serialize(model, 'base floor down') };
}

const LampDesign = createLampDesign();

if (typeof module !== 'undefined') module.exports = LampDesign;
