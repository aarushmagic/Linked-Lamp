// Orthographic view of the assembled hexagon. Textures estimate transmitted
// light from the same capped thickness field used by the STL generator.
function lampPreview(canvas, select) {
    const { columns, rows, relief, topThickness, skin, outer, height, roof, rim } = Lithophane;
    const ctx = canvas.getContext('2d');
    const scale = canvas.width / 160, step = Math.PI / 3;
    const textures = Array(7);
    let faces, lit = true, yaw = .40, pitch = .43, drag, pending;
    let hits = [];

    function texture(index) {
        if (textures[index]) return textures[index];
        const face = faces[index], top = index === 6;
        const image = document.createElement('canvas');
        const w = image.width = top ? 450 : columns + 1;
        const h = image.height = top ? 390 : rows + 1;
        const context = image.getContext('2d');
        const pixels = context.createImageData(w, h);
        const field = top ? null : relief(face);
        for (let y = 0; y < h; y++) {
            for (let x = 0; x < w; x++) {
                const i = x*h + y;
                const mm = top ? topThickness(face, (2*y/(h-1)-1)*outer, (2*x/(w-1)-1)*outer*2/Math.sqrt(3))
                    : skin + field[i];
                let value = 1;
                if (lit) {
                    value = Math.min(1, Math.exp(-.84 * (mm - .8)));
                } else if (!top && face?.outside && x && y) {
                    // Raking light reveals only relief on the outside.
                    value = .92 + .45 * (2*field[i] - field[i-h] - field[i-1]);
                }
                const p = 4 * (y*w + x);
                pixels.data[p] = 255 * value;
                pixels.data[p+1] = (lit ? 243 : 255) * value;
                pixels.data[p+2] = (lit ? 217 : 255) * value;
                pixels.data[p+3] = 255;
            }
        }
        context.putImageData(pixels, 0, 0);
        textures[index] = image;
        return image;
    }

    function draw() {
        pending = null;
        hits = [];
        const up = Math.sin(pitch), vertical = Math.cos(pitch);
        const c = Math.cos(yaw), s = Math.sin(yaw);
        const base = 31.242, bottom = base + height;
        const middle = bottom / 2;
        ctx.resetTransform();
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.translate(canvas.width/2, canvas.height/2);
        ctx.scale(scale, scale);
        const shadow = ctx.createRadialGradient(0, 0, 6, 0, 0, 65);
        shadow.addColorStop(0, '#26170d55');
        shadow.addColorStop(1, '#26170d00');
        ctx.save();
        ctx.translate(0, middle * vertical);
        ctx.scale(1, Math.max(.19, up));
        ctx.fillStyle = shadow;
        ctx.fillRect(-67,-67,134,134);
        ctx.restore();

        // Local coordinates run left to right and down on each wall. Wall 1
        // is over the touch mark and lies along the lower edge of the top crop.
        for (let i = 0; i < 6; i++) {
            const front = Math.cos(i*step - yaw), side = Math.sin(i*step - yaw);
            if (front < .0001) continue;
            const half = outer / Math.sqrt(3);
            ctx.save();
            ctx.transform(front, -up*side, 0, vertical, side*outer, up*front*outer - middle*vertical);
            const shade = .78 + .16*front - .13*side;
            ctx.fillStyle = 'rgb(' + [54*shade, 81*shade, 103*shade].join(',') + ')';
            ctx.fillRect(-half-.06, height-.06, 2*half+.12, base+.06);
            ctx.fillStyle = '#09142652';
            if (i === 0) {
                ctx.beginPath();
                ctx.arc(0, bottom-12.27, 3.68, 0, Math.PI*2);
                ctx.strokeStyle = '#0e1b2866';
                ctx.lineWidth = .48;
                ctx.stroke();
            } else if (i === 3) {
                ctx.beginPath();
                ctx.roundRect(-4.83, bottom-18.11, 9.66, 3.81, 1.9);
                ctx.fill();
            }
            const path = new Path2D();
            path.rect(-half-.06, 0, 2*half+.12, height);
            hits.push({ path, matrix: ctx.getTransform(), index: i });
            ctx.fillStyle = lit ? '#fff3d9' : '#fff';
            const bleed = faces[i]?.wrap ? half / columns : 0;
            if (bleed) {
                // The first and last samples sit on the edges. Extend their
                // half pixels past the join so no bright backing shows through.
                // Overlap the texture vertically to cover antialiased edges.
                ctx.fillRect(-half-.06, 0, 2*half+.12, roof+.3);
                ctx.fillRect(-half-.06, height-rim-.3, 2*half+.12, rim+.3);
            } else ctx.fill(path);
            ctx.drawImage(texture(i), -half-bleed, roof, 2*(half+bleed), height - rim - roof);
            const gradient = ctx.createLinearGradient(0, 0, 0, height);
            gradient.addColorStop(0, 'rgba(24,19,16,' + (1-shade)*.65 + ')');
            gradient.addColorStop(1, 'rgba(24,19,16,' + (1-shade)*.95 + ')');
            ctx.fillStyle = gradient;
            ctx.fill(path);
            ctx.restore();
        }
        // The top is a horizontal XY plane, so it stays flat when tilted.
        ctx.save();
        ctx.transform(c, up*s, -s, up*c, 0, -middle*vertical);
        const radius = 2*outer / Math.sqrt(3);
        const path = new Path2D();
        for (let i = 0; i < 6; i++) path.lineTo(radius*Math.cos(i*step), radius*Math.sin(i*step));
        path.closePath();
        hits.push({ path, matrix: ctx.getTransform(), index: 6 });
        ctx.clip(path);
        ctx.drawImage(texture(6), -radius, -outer, radius*2, outer*2);
        ctx.restore();
    }

    function redraw() {
        pitch = Math.max(.05, Math.min(Math.PI/2, pitch));
        if (!pending) pending = requestAnimationFrame(draw);
    }
    canvas.onpointerdown = event => {
        if (!event.isPrimary || event.button !== 0) return;
        canvas.setPointerCapture(event.pointerId);
        drag = { x: event.clientX, y: event.clientY, yaw, pitch };
    };
    canvas.onpointermove = event => {
        if (!drag || !canvas.hasPointerCapture(event.pointerId)) return;
        const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
        if (Math.hypot(dx,dy) < 4 && !drag.moved) return;
        drag.moved = true;
        yaw = drag.yaw - dx*5/canvas.clientWidth;
        pitch = drag.pitch + dy*3/canvas.clientWidth;
        redraw();
    };
    canvas.onpointerup = event => {
        if (!drag || drag.moved || !event.isPrimary) return;
        const box = canvas.getBoundingClientRect();
        const point = new DOMPoint((event.clientX-box.left)*canvas.width/box.width,
            (event.clientY-box.top)*canvas.height/box.height);
        ctx.resetTransform();
        for (const hit of hits.slice().reverse()) {
            const local = point.matrixTransform(hit.matrix.inverse());
            if (ctx.isPointInPath(hit.path, local.x, local.y)) {
                select(hit.index);
                return;
            }
        }
    };
    canvas.onlostpointercapture = () => drag = null;
    canvas.onkeydown = event => {
        switch (event.key) {
            case 'ArrowLeft': yaw += .18; break;
            case 'ArrowRight': yaw -= .18; break;
            case 'ArrowUp': pitch += .15; break;
            case 'ArrowDown': pitch -= .15; break;
            default: return;
        }
        event.preventDefault();
        redraw();
    };
    return {
        update(next, index) {
            faces = next;
            if (index == null) textures.fill(null);
            else if (next[index]?.wrap) textures.fill(null, 0, 6);
            else textures[index] = null;
            redraw();
        },
        // Half steps centre a corner. Wall centres are 0 through 5, and
        // -0.5 and 5.5 both look at the join between walls 6 and 1.
        focus(i) {
            yaw = i === 6 ? 0 : step*i;
            pitch = i === 6 ? Math.PI/2 : .26;
            redraw();
        },
        light(on) {
            lit = on;
            textures.fill(null);
            redraw();
        }
    };
}

// A built-in illustration lets visitors explore the editor without a file.
function landscape(panoramic = false) {
    const canvas = document.createElement('canvas');
    const width = canvas.width = panoramic ? 3285 : 1440;
    canvas.height = 700;
    const ctx = canvas.getContext('2d');
    const sky = ctx.createLinearGradient(0, 0, 0, 700);
    sky.addColorStop(0, '#818181');
    sky.addColorStop(.49, '#f8f8f8');
    sky.addColorStop(1, '#898989');
    ctx.fillStyle = sky;
    ctx.fillRect(0,0,width,700);
    ctx.fillStyle = '#fff';
    ctx.beginPath();
    ctx.arc(panoramic ? 370 : 774, 185, 86, 0, 2*Math.PI);
    ctx.fill();
    function tree(x, y, h) {
        ctx.fillRect(x-h*.018, y-h*.7, h*.036, h*.72);
        for (let j = 0; j < 5; j++) {
            const w = h*(.08+j*.027), base = y - h*(.65-j*.14);
            ctx.beginPath();
            ctx.moveTo(x-w, base);
            ctx.lineTo(x, base-.35*h);
            ctx.lineTo(x+w, base);
            ctx.fill();
        }
    }
    // Whole cycles across the panorama join the ridges at the seam.
    const wave = frequency => panoramic ? Math.round(width * frequency / (2*Math.PI)) * (2*Math.PI) / width : frequency;
    const [a,b,c,d] = [.012, .021, .077, .21].map(wave);
    for (let layer = 0; layer < 5; layer++) {
        ctx.fillStyle = ['#aaaaaa','#878787','#565656','#323232','#101010'][layer];
        for (let x = 0; x < width; x++) {
            const t = x + layer*315;
            const y = 277 + layer*89 + Math.sin(t*a)*49 + Math.sin(t*b)*28 +
                Math.sin(t*c)*6 + Math.sin(t*d)*3;
            ctx.fillRect(x, y, 1, 700-y);
            if (layer >= 2 && x % 9 === 0) {
                const h = (layer-1)*(21+14*Math.sin(t*5));
                tree(x, y+9, h);
                if (panoramic && x === 0) tree(width, y+9, h);
            }
        }
    }
    if (panoramic) {
        tree(93, 680, 294);
        tree(1660, 687, 230);
        tree(2130, 690, 391);
        tree(2900, 660, 293);
    }
    tree(570, 680, 317);
    tree(901, 708, 215);
    tree(1180, 655, 346);
    return canvas;
}
