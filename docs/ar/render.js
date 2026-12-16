// Geometry is already in metres. The only allowed model transform is a yaw
// about the vertical axis followed by a translation on the detected table.
const vertex = `#version 300 es
layout(location=0) in vec3 point;
uniform mat4 projection, view;
uniform vec3 position;
uniform mat2 rotation;
out vec3 world;
out vec2 ground;
void main() {
    ground = point.xz;
    world = point;
    world.xz = rotation * ground;
    world += position;
    gl_Position = projection * view * vec4(world, 1.0);
}`;

const fragment = `#version 300 es
precision highp float;
in vec3 world;
in vec2 ground;
uniform vec3 color;
uniform bool diffuser, illuminated, shadow, placing;
uniform sampler2D footprint;
uniform float radius;
out vec4 pixel;
void main() {
    if (shadow) {
        vec2 uv = ground / radius;
        float density = texture(footprint, uv * 0.5 + 0.5).a;
        float ring = placing ? 1.0 - smoothstep(0.009, 0.022, abs(length(uv) - 0.91)) : 0.0;
        pixel = vec4(vec3(ring), max(0.53 * density, ring));
        return;
    }
    vec3 n = normalize(cross(dFdx(world), dFdy(world)));
    float sun = max(0.0, dot(n, normalize(vec3(-0.6, 0.9, 0.45))));
    float light = 0.75 + 0.28 * sun + 0.09 * n.y;
    vec3 rgb = color * light + 0.036 * light;
    if (diffuser) {
        rgb = illuminated ? vec3(1.0, 0.75, 0.43) + vec3(0.0, 0.19, 0.30) * light
                          : vec3(0.95 * light);
    }
    pixel = vec4(rgb, 1.0);
}`;

// Blur only triangles in contact with the table. This also handles the two
// distinct footprints of Better Together without assuming a circular base.
function contactShadow(gl, { positions, faces }) {
    let radius = 0;
    for (let i = 0; i < positions.length; i += 3) {
        if (!positions[i+1]) radius = Math.max(radius, Math.hypot(positions[i], positions[i+2]));
    }
    radius += .024;
    const map = document.createElement('canvas');
    map.width = map.height = 256;
    const ctx = map.getContext('2d');
    ctx.translate(128, 128);
    ctx.scale(128 / radius, 128 / radius);
    ctx.beginPath();
    for (let i = 0; i < faces.length; i += 3) {
        const a = 3 * faces[i], b = 3 * faces[i+1], c = 3 * faces[i+2];
        if (positions[a+1] || positions[b+1] || positions[c+1]) continue;
        ctx.moveTo(positions[a], positions[a+2]);
        ctx.lineTo(positions[b], positions[b+2]);
        ctx.lineTo(positions[c], positions[c+2]);
        ctx.closePath();
    }
    ctx.filter = 'blur(10px)';
    ctx.fill();
    ctx.filter = 'blur(3px)';
    ctx.fill();
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, map);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    return radius;
}

export function renderer(gl, lamp) {
    const program = gl.createProgram();
    for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]]) {
        const shader = gl.createShader(type);
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
    gl.useProgram(program);
    const uniform = {};
    for (const name of ['projection', 'view', 'position', 'rotation', 'color', 'diffuser',
        'illuminated', 'shadow', 'placing', 'radius']) uniform[name] = gl.getUniformLocation(program, name);

    function upload({ positions, faces }) {
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ARRAY_BUFFER, positions, gl.STATIC_DRAW);
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, gl.createBuffer());
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, faces, gl.STATIC_DRAW);
        return () => {
            gl.bindVertexArray(vao);
            gl.drawElements(gl.TRIANGLES, faces.length, gl.UNSIGNED_SHORT, 0);
        };
    }

    const r = contactShadow(gl, lamp.Base);
    gl.uniform1f(uniform.radius, r);
    const shadow = upload({
        positions: new Float32Array([-r,0,-r, r,0,-r, r,0,r, -r,0,r]),
        faces: new Uint16Array([0,2,1, 0,3,2])
    });
    const parts = Object.entries(lamp).map(([name, mesh]) => ({ name, draw: upload(mesh) }));
    gl.enable(gl.DEPTH_TEST);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    return (view, pose, placing, { color, on }) => {
        const c = Math.cos(pose.yaw), s = Math.sin(pose.yaw);
        gl.uniformMatrix4fv(uniform.projection, false, view.projectionMatrix);
        gl.uniformMatrix4fv(uniform.view, false, view.transform.inverse.matrix);
        gl.uniform3f(uniform.position, pose.x, pose.y, pose.z);
        gl.uniformMatrix2fv(uniform.rotation, false, [c, -s, s, c]);
        gl.uniform3f(uniform.color, color[0] / 255, color[1] / 255, color[2] / 255);
        gl.uniform1i(uniform.illuminated, on);
        gl.uniform1i(uniform.placing, placing);
        gl.uniform1i(uniform.shadow, true);
        gl.enable(gl.BLEND);
        gl.depthMask(false);
        shadow();
        gl.depthMask(true);
        gl.disable(gl.BLEND);
        gl.uniform1i(uniform.shadow, false);
        gl.enable(gl.CULL_FACE);
        for (const part of parts) {
            gl.uniform1i(uniform.diffuser, part.name === 'Diffuser');
            part.draw();
        }
        gl.disable(gl.CULL_FACE);
    };
}
