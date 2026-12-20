// Orthographic rasterizer with a depth buffer, like the gallery. Interpolate
// lighting across the flutes. Keep the cap and CAD faces sharply delineated.
function lampRenderer(canvas) {
    const ctx = canvas.getContext('2d');
    let frame, depth;
    let screen = new Float32Array(0), light = new Float32Array(0);

    function render(model, { yaw, pitch, zoom, base, view, lit, miniature }) {
        const w = canvas.width, h = canvas.height;
        if (!frame || frame.width !== w || frame.height !== h) {
            frame = ctx.createImageData(w,h);
            depth = new Float32Array(w*h);
        }
        const pixels = frame.data;
        pixels.fill(0);
        depth.fill(-Infinity);
        const c = Math.cos(yaw), s = Math.sin(yaw), up = Math.sin(pitch), forward = Math.cos(pitch);
        const seat = base && view === 'assembly' ? LampDesign.mount.seat : 0;
        const height = view === 'base' ? 34.242 : seat + model.size[2];
        const radius = Math.max(view === 'base' ? 0 : model.radius, base && view !== 'diffuser' ? 56 : 0);
        const space = h*(miniature ? .86 : .92);
        // The diagonal fits every tilt. Using the current projected height
        // here would change the zoom whenever the user rotates the model.
        const scale = zoom * Math.min(w*.83/(2*radius), space/Math.hypot(height, 2*radius));
        const cx = w/2, cy = h*.49;
        const length = Math.max(model.points.length, base?.points.length || 0);
        if (screen.length < length) {
            screen = new Float32Array(length);
            light = new Float32Array(length/3);
        }

        function project(p, shift) {
            for (let k = 0; k < p.length; k += 3) {
                const x = p[k], y = p[k+1], z = p[k+2] + shift - height/2;
                const front = c*x+s*y;
                screen[k] = cx + scale*(c*y-s*x);
                screen[k+1] = cy + scale*(up*front-forward*z);
                screen[k+2] = scale*(forward*front+up*z);
            }
        }

        function illuminate() {
            const { points: p, n, inside, top } = model;
            // Cross the angular and vertical tangents of the true surface.
            for (let i = 0; i < inside; i++) {
                const k = i*3, col = i%n;
                const a = k+3*(col === 0 ? n-1 : -1), b = k+3*(col === n-1 ? 1-n : 1);
                const down = i < n ? k : k-3*n, above = i >= inside-n ? k : k+3*n;
                const ux = p[b]-p[a], uy = p[b+1]-p[a+1];
                const vx = p[above]-p[down], vy = p[above+1]-p[down+1], vz = p[above+2]-p[down+2];
                const nx = uy*vz, ny = -ux*vz, nz = ux*vy-uy*vx;
                const norm = Math.sqrt(nx*nx+ny*ny+nz*nz);
                const side = (c*ny-s*nx)/norm, front = (c*nx+s*ny)/norm;
                const key = -.78*side + .4*front + .48*nz/norm;
                const curvature = ((2*p[k]-p[a]-p[b])*nx + (2*p[k+1]-p[a+1]-p[b+1])*ny)/norm;
                const groove = Math.max(-.24, Math.min(.13, curvature*(n/384)**2 * .95));
                const t = p[k+2]/model.size[2];
                const backing = Math.min(i + inside, top-1)*3;
                const dx = p[k]-p[backing], dy = p[k+1]-p[backing+1];
                const density = i < inside-n ? Math.max(0, Math.sqrt(dx*dx+dy*dy)-.91) : 0;
                const highlight = Math.max(0, key)**6;
                light[i] = lit ? .47 + .37*key + groove + .06*highlight +
                    .09*Math.sin(3*t) - .54*density - .21*Math.exp(-t*20) - .1*(1-front)
                    : .44 + .42*key + .08*highlight + .65*groove;
            }
        }

        function part(indices, shade) {
            const p = screen;
            for (let i = 0; i < indices.length; i += 3) {
                const ia = indices[i], ib = indices[i+1], ic = indices[i+2];
                if (shade && view === 'assembly' && base && ia >= model.inside && ia !== model.top) continue;
                const a = 3*ia, b = 3*ib, d = 3*ic;
                const x = p[a], y = p[a+1], z = p[a+2];
                const ux = p[b]-x, uy = p[b+1]-y, uz = p[b+2]-z;
                const vx = p[d]-x, vy = p[d+1]-y, vz = p[d+2]-z;
                const area = uy*vx-ux*vy;
                if (area <= .000001) continue;
                const left = Math.max(0,Math.ceil(Math.min(x,p[b],p[d])));
                const right = Math.min(w-1,Math.floor(Math.max(x,p[b],p[d])));
                const first = Math.max(0,Math.ceil(Math.min(y,p[b+1],p[d+1])));
                const last = Math.min(h-1,Math.floor(Math.max(y,p[b+1],p[d+1])));
                if (left > right || first > last) continue;
                let value, uLight = 0, vLight = 0;
                if (shade && ia < model.inside && ib < model.inside && ic < model.inside) {
                    value = light[ia];
                    uLight = light[ib]-value;
                    vLight = light[ic]-value;
                } else if (shade && ia === model.top) {
                    value = lit ? .88 : .8;
                } else {
                    const nx = uz*vy-uy*vz, ny = ux*vz-uz*vx;
                    const key = (-.68*nx-.66*ny+.32*area)/Math.sqrt(nx*nx+ny*ny+area*area);
                    value = shade ? .19 + .23*key : .42 + .5*key;
                }
                for (let py = first; py <= last; py++) {
                    let u = (py-y)*vx - (left-x)*vy;
                    let v = (left-x)*uy - (py-y)*ux;
                    for (let px = left; px <= right; px++, u -= vy, v += uy) {
                        if (u < -1e-4 || v < -1e-4 || u+v > area+1e-4) continue;
                        const at = py*w+px;
                        const distance = z + (u*uz+v*vz)/area;
                        if (distance <= depth[at]) continue;
                        depth[at] = distance;
                        const amount = value + (u*uLight+v*vLight)/area;
                        const k = 4*at;
                        if (!shade) {
                            const level = height/2 + (up*distance - forward*(py-cy))/scale;
                            const reflect = lit && seat ? Math.max(0,(level-seat+8)/8)**3 : 0;
                            const shade = .72 + .28*Math.min(1,level/31);
                            pixels[k] = (19 + 70*amount)*shade + 46*reflect;
                            pixels[k+1] = (26 + 76*amount)*shade + 32*reflect;
                            pixels[k+2] = (33 + 83*amount)*shade + 18*reflect;
                        } else if (lit) {
                            pixels[k] = 212 + 96*amount;
                            pixels[k+1] = 128 + 138*amount;
                            pixels[k+2] = 56 + 169*amount;
                        } else {
                            pixels[k] = 148 + 124*amount;
                            pixels[k+1] = 145 + 124*amount;
                            pixels[k+2] = 140 + 124*amount;
                        }
                        pixels[k+3] = 255;
                    }
                }
            }
        }
        if (base && view !== 'diffuser') {
            project(base.points, 0);
            part(base.indices, false);
        }
        if (view !== 'base') {
            project(model.points, seat);
            illuminate();
            part(model.indices, true);
        }
        ctx.putImageData(frame, 0, 0);
        if (up >= 0 && !miniature) {
            ctx.save();
            ctx.globalCompositeOperation = 'destination-over';
            ctx.translate(cx, cy+scale*height*forward/2);
            ctx.scale(scale, scale*Math.max(.15,up));
            const shadow = ctx.createRadialGradient(0,0,20,0,0,Math.min(76,w/(2*scale)));
            shadow.addColorStop(0, '#29150768');
            shadow.addColorStop(.42, '#3d221147');
            shadow.addColorStop(1, '#53372800');
            ctx.fillStyle = shadow;
            ctx.fillRect(-80,-80,160,160);
            ctx.restore();
        }
    }
    return render;
}

function designerPreview(canvas) {
    const render = lampRenderer(canvas);
    const camera = { lit: true, view: 'assembly' };
    let model, drag, pending;
    function draw() {
        if (pending) return;
        pending = requestAnimationFrame(() => {
            pending = null;
            if (!model || !canvas.clientWidth) return;
            const scale = Math.min(2, 1500/canvas.clientWidth, 1250/canvas.clientHeight);
            const w = Math.round(canvas.clientWidth*scale), h = Math.round(canvas.clientHeight*scale);
            if (canvas.width !== w || canvas.height !== h) {
                canvas.width = w;
                canvas.height = h;
            }
            render(model, camera);
        });
    }
    function move(yaw, pitch, zoom) {
        camera.yaw = yaw;
        camera.pitch = Math.max(-Math.PI/2,Math.min(Math.PI/2,pitch));
        camera.zoom = Math.max(.6,Math.min(3,zoom));
        draw();
    }
    function reset() {
        move(Math.PI+.34, camera.view === 'base' ? .88 : camera.view === 'diffuser' ? -.52 : .26, 1);
    }
    function zoom(factor) {
        move(camera.yaw,camera.pitch,camera.zoom*factor);
    }
    reset();
    new ResizeObserver(draw).observe(canvas);
    canvas.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        canvas.setPointerCapture(event.pointerId);
        drag = { x:event.clientX, y:event.clientY, yaw:camera.yaw, pitch:camera.pitch };
    };
    canvas.onpointermove = event => {
        if (!drag || !canvas.hasPointerCapture(event.pointerId)) return;
        const speed = 5/canvas.clientWidth;
        move(drag.yaw - (event.clientX-drag.x)*speed, drag.pitch + (event.clientY-drag.y)*speed, camera.zoom);
    };
    canvas.onlostpointercapture = () => drag = null;
    canvas.onkeydown = event => {
        const { yaw, pitch, zoom: z } = camera;
        switch (event.key) {
            case 'ArrowLeft': move(yaw+.15,pitch,z); break;
            case 'ArrowRight': move(yaw-.15,pitch,z); break;
            case 'ArrowUp': move(yaw,pitch+.15,z); break;
            case 'ArrowDown': move(yaw,pitch-.15,z); break;
            case 'Home': reset(); break;
            case '+': case '=': zoom(1.2); break;
            case '-': zoom(1/1.2); break;
            default: return;
        }
        event.preventDefault();
    };
    canvas.addEventListener('wheel', event => {
        event.preventDefault();
        zoom(event.deltaY < 0 ? 1.1 : 1/1.1);
    }, { passive: false });
    return {
        update(next, base) { model = next; camera.base = base; draw(); },
        side() { move(Math.PI+.85,.34,1); },
        front() { move(Math.PI,.06,1); },
        setView(view) { camera.view = view; reset(); },
        light(on) { camera.lit = on; draw(); },
        reset, zoom
    };
}
