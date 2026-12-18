// The catalog loads only posters. Load one indexed mesh when its dialog opens.
const viewer = document.querySelector('#viewer');
const canvas = viewer.querySelector('canvas');
const context = canvas.getContext('2d');
const statusText = viewer.querySelector('[role=status]');
const baseOnly = viewer.querySelector('#base-only');
const hardwareButtons = viewer.querySelectorAll('[data-hardware]');
const appearance = viewer.querySelector('#appearance');
const light = viewer.querySelector('#light');
const palette = viewer.querySelector('#palette');
const customColor = viewer.querySelector('#custom-color');
const filamentColors = {
    Graphite: '#353538', Porcelain: '#f5f2e9', Sand: '#d5b591',
    Terracotta: '#c95734', Rose: '#bb395d', Spruce: '#237864', Cobalt: '#3659af'
};
let currentSlug, illuminated, swatches;
const size = canvas.width;
const frame = context.createImageData(size, size);
const depth = new Float32Array(size * size);
let request, model, designColor, defaultAngle, defaultPitch, hardware, drag, pendingFrame;
let yaw, pitch, zoom;

function readMesh(buffer) {
    // tools/build_designs.py stores XYZ in 0.01 mm. The fourth header field
    // is reserved so existing meshes keep their original offsets.
    const counts = new Uint32Array(buffer, 0, 5);
    const points = new Int16Array(buffer, counts.byteLength, counts[0]);
    const mesh = { points, projected: new Float32Array(points.length) };
    let offset = counts.byteLength + points.byteLength;
    for (const [i, part] of ['pcb', 'neopixel', null, 'diffuser'].entries()) {
        const count = counts[i + 1];
        if (part) mesh[part] = new Uint16Array(buffer, offset, count);
        offset += count * Uint16Array.BYTES_PER_ELEMENT;
    }
    return mesh;
}

function fitModel() {
    if (!model) return;
    const parts = [model[hardware]];
    if (!baseOnly.checked) parts.push(model.diffuser);
    const low = [Infinity, Infinity, Infinity];
    const high = [-Infinity, -Infinity, -Infinity];
    for (const indices of parts) {
        for (const index of indices) {
            for (let axis = 0; axis < 3; axis++) {
                const value = model.points[index * 3 + axis];
                low[axis] = Math.min(low[axis], value);
                high[axis] = Math.max(high[axis], value);
            }
        }
    }
    const center = low.map((v, i) => (v + high[i]) / 2);
    const height = (high[2] - low[2]) / 100;
    viewer.querySelector('#lamp-height').textContent = height + ' mm tall';
    const footprint = [];
    const base = model[hardware];
    for (let i = 0; i < base.length; i += 3) {
        const a = 3 * base[i], b = 3 * base[i + 1], c = 3 * base[i + 2];
        if (model.points[a+2] === low[2] && model.points[b+2] === low[2] && model.points[c+2] === low[2]) {
            footprint.push(a, b, c);
        }
    }
    model.footprint = footprint;
    let radius = 0;
    for (const indices of parts) {
        for (const index of indices) {
            const i = index * 3;
            radius = Math.max(radius, (model.points[i] - center[0]) ** 2 +
                (model.points[i + 1] - center[1]) ** 2 + (model.points[i + 2] - center[2]) ** 2);
        }
    }
    model.center = center;
    model.scale = size * .45 / Math.sqrt(radius);
    redraw();
}

// Orthographic projection and a depth buffer keep rotation available on
// devices without WebGL. Draw only when the view changes.
function draw() {
    pendingFrame = null;
    if (!model) return;
    const { points, projected, center, scale } = model;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const up = Math.sin(pitch), forward = Math.cos(pitch);
    const factor = scale * zoom;
    for (let i = 0; i < points.length; i += 3) {
        const x = (points[i] - center[0]) * factor;
        const y = (points[i + 1] - center[1]) * factor;
        const z = (points[i + 2] - center[2]) * factor;
        const front = c * x + s * y;
        projected[i] = size / 2 - s * x + c * y;
        projected[i + 1] = size / 2 + up * front - forward * z;
        projected[i + 2] = forward * front + up * z;
    }
    frame.data.fill(0);
    depth.fill(-Infinity);
    drawPart(model[hardware], designColor);
    if (!baseOnly.checked) drawPart(model.diffuser, null);
    context.putImageData(frame, 0, 0);

    // Project the contact shadow onto the same plane as the bottom of the base.
    if (pitch > 0) {
        context.save();
        context.globalCompositeOperation = 'destination-over';
        context.fillStyle = '#1d161033';
        context.shadowBlur = 38 * zoom;
        context.shadowColor = '#1d16108a';
        context.beginPath();
        for (let i = 0; i < model.footprint.length; i += 3) {
            const a = model.footprint[i], b = model.footprint[i+1], c = model.footprint[i+2];
            context.moveTo(projected[a], projected[a+1]);
            context.lineTo(projected[b], projected[b+1]);
            context.lineTo(projected[c], projected[c+1]);
            context.closePath();
        }
        context.fill();
        context.restore();
    }
}

function drawPart(indices, color) {
    const p = model.projected;
    const pixels = frame.data;
    for (let i = 0; i < indices.length; i += 3) {
        const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2];
        const x = p[a], y = p[a + 1], z = p[a + 2];
        const ux = p[b] - x, uy = p[b + 1] - y, uz = p[b + 2] - z;
        const vx = p[c] - x, vy = p[c + 1] - y, vz = p[c + 2] - z;
        const area = uy * vx - ux * vy;
        if (area <= 0.000001) continue; // Back-facing or edge-on.

        // Neutral lighting keeps every white face achromatic as it turns.
        const nx = uz * vy - uy * vz, ny = ux * vz - uz * vx;
        const light = (-.64 * nx - .69 * ny + .33 * area) / Math.sqrt(nx * nx + ny * ny + area * area);
        const white = 255 * (.91 + .15 * light);
        const tint = .86 + .42 * light;
        const red = color ? 12 + color[0] * tint : illuminated ? 255 : white;
        const green = color ? 12 + color[1] * tint : illuminated ? 226 + 26 * light : white;
        const blue = color ? 12 + color[2] * tint : illuminated ? 157 + 58 * light : white;

        // Interpolate depth inside each triangle using barycentric coordinates.
        const left = Math.max(0, Math.ceil(Math.min(x, p[b], p[c])));
        const right = Math.min(size - 1, Math.floor(Math.max(x, p[b], p[c])));
        const top = Math.max(0, Math.ceil(Math.min(y, p[b + 1], p[c + 1])));
        const bottom = Math.min(size - 1, Math.floor(Math.max(y, p[b + 1], p[c + 1])));
        for (let py = top; py <= bottom; py++) {
            let u = (py - y) * vx - (left - x) * vy;
            let v = (left - x) * uy - (py - y) * ux;
            for (let px = left; px <= right; px++, u -= vy, v += uy) {
                if (u < -1e-5 || v < -1e-5 || u + v > area + 1e-5) continue;
                const point = py * size + px;
                const distance = z + (u * uz + v * vz) / area;
                if (distance <= depth[point]) continue;
                depth[point] = distance;
                const pixel = point * 4;
                pixels[pixel] = red;
                pixels[pixel + 1] = green;
                pixels[pixel + 2] = blue;
                pixels[pixel + 3] = 255;
            }
        }
    }
}

function redraw() {
    pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pitch));
    zoom = Math.max(.6, Math.min(3, zoom));
    if (!pendingFrame) pendingFrame = requestAnimationFrame(draw);
}

function resetView() {
    yaw = defaultAngle * Math.PI / 180;
    pitch = baseOnly.checked ? Math.PI / 3 : defaultPitch;
    zoom = 1;
    redraw();
}

function chooseHardware(id) {
    hardware = id;
    hardwareButtons.forEach(button => button.setAttribute('aria-pressed', button.dataset.hardware === id));
    fitModel();
}

function setColor(hex) {
    customColor.value = hex;
    designColor = hex.slice(1).match(/../g).map(value => parseInt(value, 16));
    let selected;
    for (const button of palette.querySelectorAll('button')) {
        const match = button.dataset.color === hex;
        button.setAttribute('aria-pressed', match);
        if (match) selected = button.title;
    }
    customColor.parentElement.classList.toggle('selected', !selected);
    appearance.querySelector('#color-name').textContent = selected || hex.toUpperCase();
    redraw();
}

function setLight(on) {
    illuminated = on;
    light.disabled = baseOnly.checked;
    light.setAttribute('aria-pressed', on && !light.disabled);
    light.querySelector('span').textContent = on && !light.disabled ? 'Light on' : 'Light off';
    redraw();
}

function openLamp(design, slug, preferred, options = {}) {
    currentSlug = slug;
    model = null;
    prepareAR();
    viewer.querySelector('#lamp-name').textContent = design.name;
    statusText.textContent = 'Loading 3D view…';
    context.clearRect(0, 0, size, size);
    swatches = { Original: design.color, ...filamentColors };
    palette.querySelectorAll('button').forEach(button => button.remove());
    for (const [name, color] of Object.entries(swatches)) {
        const button = document.createElement('button');
        button.type = 'button';
        button.title = name;
        button.setAttribute('aria-label', name);
        button.dataset.color = color;
        button.style.setProperty('--swatch', color);
        button.onclick = () => setColor(color);
        palette.insertBefore(button, customColor.parentElement);
    }
    defaultAngle = design.angle ?? 215;
    defaultPitch = design.elevation ? design.elevation * Math.PI / 180 : Math.atan(1 / Math.sqrt(2));
    baseOnly.checked = !!options.baseOnly;
    setColor(options.color || design.color);
    setLight(!!options.light);
    chooseHardware(preferred);
    resetView();
    viewer.showModal();
    viewer.scrollTop = 0;

    // Browsers block fetch() between local files. Each generated classic
    // script attaches its data only to its own script element, with no globals.
    const script = document.createElement('script');
    request = script;
    script.src = `designs/${slug}.mesh.js`;
    script.onload = script.onerror = () => {
        script.remove();
        if (request !== script || !viewer.open) return;
        request = null;
        try {
            if (!script.meshData) throw new Error('Missing mesh data');
            const bytes = Uint8Array.from(atob(script.meshData), char => char.charCodeAt(0));
            model = readMesh(bytes.buffer);
            fitModel();
            statusText.textContent = '';
            lampReady();
        } catch (error) {
            console.error('Failed to load', script.src, error);
            statusText.textContent = 'The 3D preview is unavailable. You can still download the STEP files.';
        }
    };
    document.head.append(script);
}

viewer.querySelector('#close').onclick = () => viewer.close();
// A swipe on the model can suppress the next synthesized click on mobile.
// Handle a tap that starts and ends on the same control exactly once.
viewer.addEventListener('touchend', event => {
    const control = event.target.closest('button, label');
    if (!control || control.contains(customColor) || event.touches.length) return;
    const { clientX, clientY } = event.changedTouches[0];
    if (!control.contains(document.elementFromPoint(clientX, clientY))) return;
    event.preventDefault();
    control.click();
}, { passive: false });

for (const dialog of document.querySelectorAll('#viewer, #phone')) {
    dialog.addEventListener('click', event => {
        if (event.target !== dialog) return;
        const bounds = dialog.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) dialog.close();
    });
}
viewer.addEventListener('close', () => {
    if (viewer.open || !arOverlay.hidden) return;
    closeARPreview();
    request?.remove();
    request = null;
    drag = null;
    model = null;
});

hardwareButtons.forEach(button => button.onclick = () => chooseHardware(button.dataset.hardware));
customColor.oninput = () => setColor(customColor.value);
light.onclick = () => setLight(!illuminated);
baseOnly.onchange = () => {
    setLight(illuminated);
    fitModel();
    resetView();
};

canvas.addEventListener('pointerdown', event => {
    if (!event.isPrimary || event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { x: event.clientX, y: event.clientY, yaw, pitch };
});
canvas.addEventListener('pointermove', event => {
    if (!drag || !canvas.hasPointerCapture(event.pointerId)) return;
    const speed = 2 * Math.PI / canvas.clientWidth;
    yaw = drag.yaw - (event.clientX - drag.x) * speed;
    pitch = drag.pitch + (event.clientY - drag.y) * speed;
    redraw();
});
canvas.addEventListener('lostpointercapture', () => drag = null);
canvas.addEventListener('wheel', event => {
    event.preventDefault();
    zoom *= event.deltaY < 0 ? 1.1 : 1 / 1.1;
    redraw();
}, { passive: false });

viewer.querySelector('#zoom-in').onclick = () => { zoom *= 1.2; redraw(); };
viewer.querySelector('#zoom-out').onclick = () => { zoom /= 1.2; redraw(); };
viewer.querySelector('#reset').onclick = resetView;
viewer.addEventListener('keydown', event => {
    switch (event.key) {
        case 'ArrowLeft': yaw += .16; break;
        case 'ArrowRight': yaw -= .16; break;
        case 'ArrowUp': pitch -= .16; break;
        case 'ArrowDown': pitch += .16; break;
        case '+': case '=': zoom *= 1.2; break;
        case '-': zoom /= 1.2; break;
        case 'Home': resetView(); break;
        default: return;
    }
    event.preventDefault();
    redraw();
});
