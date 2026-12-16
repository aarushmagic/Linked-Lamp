import { renderer } from './render.js';
export { geometry } from './geometry.js';

// Intersect a screen ray with the *placed* tabletop. Dragging across an edge
// or over a foreground object must not change the lamp's height or scale.
export function tablePoint(pointer, camera, height) {
    const { projection: p, world: m } = camera;
    const x = (pointer.x + p[8]) / p[0];
    const y = (pointer.y + p[9]) / p[5];
    const dy = m[1] * x + m[5] * y - m[9];
    if (dy >= -.02) return null;
    const distance = (height - m[13]) / dy;
    if (distance <= 0 || distance > 5) return null;
    return {
        x: m[12] + distance * (m[0] * x + m[4] * y - m[8]),
        z: m[14] + distance * (m[2] * x + m[6] * y - m[10])
    };
}

function gestures(surface, overlay, state, signal) {
    const fingers = new Map();
    let previous;
    function point(event) {
        const rect = overlay.getBoundingClientRect();
        return {
            x: 2 * (event.clientX - rect.left) / rect.width - 1,
            y: 1 - 2 * (event.clientY - rect.top) / rect.height,
            px: event.clientX, py: event.clientY
        };
    }
    function sample() {
        const [a, b] = fingers.values();
        if (!a || !state.camera || !state.placed) return null;
        if (b) return { angle: Math.atan2(b.py - a.py, b.px - a.px) };
        return tablePoint(a, state.camera, state.placed.y);
    }
    surface.addEventListener('pointerdown', event => {
        if (!state.placed || fingers.size >= 2 || event.target !== surface) return;
        surface.setPointerCapture(event.pointerId);
        fingers.set(event.pointerId, point(event));
        previous = sample();
    }, { signal });
    surface.addEventListener('pointermove', event => {
        if (!fingers.has(event.pointerId) || !state.placed) return;
        fingers.set(event.pointerId, point(event));
        const next = sample();
        if (previous && next) {
            if (fingers.size === 2) {
                state.placed.yaw += previous.angle - next.angle;
            } else {
                state.placed.x += next.x - previous.x;
                state.placed.z += next.z - previous.z;
            }
        }
        previous = next;
    }, { signal });
    surface.addEventListener('lostpointercapture', event => {
        fingers.delete(event.pointerId);
        previous = sample();
    }, { signal });
    return () => fingers.clear();
}

export async function present(overlay, lamp, appearance) {
    const session = await navigator.xr.requestSession('immersive-ar', {
        requiredFeatures: ['hit-test', 'dom-overlay'],
        optionalFeatures: ['anchors'],
        domOverlay: { root: overlay }
    });
    const controls = new AbortController();
    const { signal } = controls;
    const surface = overlay.querySelector('#ar-surface');
    const guide = overlay.querySelector('#ar-guide');
    const place = overlay.querySelector('#ar-place');
    const reset = overlay.querySelector('#ar-reset');
    const state = { camera: null, placed: null };
    let gl, hits, anchor, anchorPosition, confirm = false, failure;
    const ended = new Promise(resolve => session.addEventListener('end', () => {
        controls.abort();
        resolve();
    }, { once: true }));
    let stopping;
    function stop() {
        if (!stopping && !signal.aborted) {
            hits?.cancel();
            stopping = session.end().catch(() => {});
        }
        return stopping;
    }
    const clearFingers = gestures(surface, overlay, state, signal);

    function scan() {
        clearFingers();
        anchor?.delete();
        anchor = null;
        confirm = false;
        state.placed = null;
        reset.disabled = true;
        place.hidden = true;
        guide.textContent = 'Move your phone slowly over a well-lit tabletop.';
    }

    function lock(hit, pose) {
        state.placed = pose;
        reset.disabled = false;
        place.hidden = true;
        // Local reference space still provides world tracking without anchors.
        if (!session.enabledFeatures?.includes('anchors') || !hit.createAnchor) return;
        anchorPosition = { ...pose };
        hit.createAnchor().then(result => {
            if (signal.aborted || state.placed !== pose) result.delete();
            else anchor = result;
        }).catch(() => {});
    }

    try {
        scan();
        overlay.querySelector('#ar-exit').addEventListener('click', stop, { signal });
        place.addEventListener('click', () => { confirm = true; }, { signal });
        reset.addEventListener('click', scan, { signal });
        overlay.addEventListener('beforexrselect', event => event.preventDefault(), { signal });
        window.addEventListener('pagehide', stop, { signal });

        const canvas = document.createElement('canvas');
        gl = canvas.getContext('webgl2', { alpha: true, antialias: true, xrCompatible: true });
        if (!gl) throw new Error('WebGL 2 unavailable');
        canvas.addEventListener('webglcontextlost', stop, { signal });
        const layer = new XRWebGLLayer(session, gl, { alpha: true });
        session.updateRenderState({ baseLayer: layer, depthNear: .02, depthFar: 10 });
        const draw = renderer(gl, lamp);
        const space = await session.requestReferenceSpace('local');
        space.addEventListener('reset', scan, { signal });
        hits = await session.requestHitTestSource({ space: await session.requestReferenceSpace('viewer') });

        function frame(time, xr) {
            if (stopping || signal.aborted) return;
            try {
                gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
                gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
                const viewer = xr.getViewerPose(space);
                const view = viewer?.views[0];
                state.camera = view && { projection: view.projectionMatrix, world: view.transform.matrix };
                let pose = state.placed, hit;
                if (!pose && view) {
                    for (const candidate of xr.getHitTestResults(hits)) {
                        const transform = candidate.getPose(space)?.transform;
                        // The hit's local Y axis is the surface normal. Reject walls.
                        if (!transform || transform.matrix[5] < .97) continue;
                        const { x, y, z } = transform.position;
                        const eye = view.transform.position;
                        if (y >= eye.y || Math.hypot(x-eye.x, y-eye.y, z-eye.z) > 4) continue;
                        hit = candidate;
                        pose = { x, y, z, yaw: Math.atan2(eye.x - x, eye.z - z) };
                        break;
                    }
                    if (confirm && hit) lock(hit, pose);
                } else if (anchor && view) {
                    const tracking = xr.getPose(anchor.anchorSpace, space)?.transform.position;
                    if (tracking) {
                        for (const axis of ['x', 'y', 'z']) pose[axis] += tracking[axis] - anchorPosition[axis];
                        anchorPosition = tracking;
                    }
                }
                confirm = false;
                const hidePlace = !hit || !!state.placed;
                if (place.hidden !== hidePlace) place.hidden = hidePlace;
                const tip = !view ? 'Tracking lost. Point back at the table.' :
                    state.placed ? 'Drag to move. Twist with two fingers to rotate.' :
                    hit ? 'Aim at the spot you want. The lamp is shown at actual size.' :
                    'Move your phone slowly over a well-lit tabletop.';
                if (guide.textContent !== tip) guide.textContent = tip;
                if (pose && view) {
                    for (const eye of viewer.views) {
                        const box = layer.getViewport(eye);
                        gl.viewport(box.x, box.y, box.width, box.height);
                        draw(eye, pose, !state.placed, appearance());
                    }
                }
                session.requestAnimationFrame(frame);
            } catch (error) {
                failure = error;
                stop();
            }
        }
        session.requestAnimationFrame(frame);
        await ended;
        if (failure) throw failure;
    } finally {
        if (!signal.aborted) await stop();
        controls.abort();
        anchor?.delete();
        gl?.getExtension('WEBGL_lose_context')?.loseContext();
    }
}
