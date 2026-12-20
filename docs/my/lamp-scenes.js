// All scenes use a 400-unit wide drawing space. Motion is sampled in seconds,
// so slow frames, switching tabs and high refresh rates don't change the pace.
const LampScenes = (() => {
    "use strict";
    const { sin, cos, PI, abs, sqrt, floor } = Math;
    const tau = PI * 2;
    const clamp = x => Math.max(0, Math.min(x, 1));
    const mix = (a, b, p) => a + (b - a) * p;
    function ease(a, b, t) {
        const p = clamp((t - a) / (b - a));
        return p * p * (3 - 2 * p);
    }

    // Stable placement for grain, stars and particles, even on the first frame.
    function random(i) {
        const n = sin(i * 127.1 + 311.7) * 43758.5453;
        return n - floor(n);
    }

    function gradient(c, x, y, u, v, ...colors) {
        const paint = c.createLinearGradient(x, y, u, v);
        colors.forEach((color, i) => paint.addColorStop(i / (colors.length - 1), color));
        return paint;
    }

    function oval(c, x, y, rx, ry, color) {
        c.fillStyle = color;
        c.beginPath();
        c.ellipse(x, y, rx, ry, 0, 0, tau);
        c.fill();
    }

    function glow(c, x, y, rx, ry, color, opacity = 1) {
        c.save();
        c.globalAlpha *= clamp(opacity);
        c.translate(x, y);
        c.scale(rx, ry);
        const g = c.createRadialGradient(0, 0, 0, 0, 0, 1);
        g.addColorStop(0, color);
        g.addColorStop(0.45, color + "70");
        g.addColorStop(1, color + "00");
        c.fillStyle = g;
        c.fillRect(-1, -1, 2, 2);
        c.restore();
    }

    function line(c, x, y, u, v, color, width = 1) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.beginPath();
        c.moveTo(x, y);
        c.lineTo(u, v);
        c.stroke();
    }

    function shape(c, path, fill, edge, width = 1) {
        const p = new Path2D(path);
        if (fill) {
            c.fillStyle = fill;
            c.fill(p);
        }
        if (edge) {
            c.lineWidth = width;
            c.strokeStyle = edge;
            c.stroke(p);
        }
    }

    function surface(w, h) {
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        return canvas.getContext("2d");
    }

    // Sample a small wrapping noise tile with bilinear interpolation.
    const tile = Float32Array.from({ length: 256 * 256 }, (_, i) => random(i) - 0.5);
    function noise(x, y) {
        const ix = floor(x), iy = floor(y);
        const l = ix & 255, r = (ix + 1) & 255;
        const a = (iy & 255) << 8, b = ((iy + 1) & 255) << 8;
        return mix(mix(tile[a + l], tile[a + r], x - ix),
                   mix(tile[b + l], tile[b + r], x - ix), y - iy);
    }

    // Paint the hot gas as one continuous field. Displacing the samples
    // sideways as they rise makes the tips curl, split and detach.
    const flame = surface(200, 192);
    const pixels = flame.createImageData(200, 192);
    const heatColors = [
        [255, 46, 5, 0], [255, 53, 9, 160], [255, 89, 8, 240],
        [255, 141, 9, 255], [255, 204, 41, 255], [255, 235, 119, 255],
        [255, 252, 211, 255]
    ];
    const palette = Uint8ClampedArray.from({ length: 1024 }, (_, i) => {
        const f = (i >> 2) * (heatColors.length - 1) / 256;
        return mix(heatColors[floor(f)][i % 4], heatColors[floor(f) + 1][i % 4], f % 1);
    });
    function fireField(t) {
        const data = pixels.data;
        for (let row = 0; row < 192; row++) {
            const y = 1 - row / 192;
            const flow = 5 * y - 3.8 * t;
            const sway = 0.2 * y * sin(6 * y - 3 * t) + 0.1 * y * sin(t * 4.8);
            for (let col = 0; col < 200; col++) {
                const x = (col - 100) / 100;
                const curl = noise(x * 3 + 0.6 * t, flow);
                const u = x + sway + (0.17 + y * 0.46) * curl;
                const turbulence = noise(7 * u - t * 0.55, flow + curl)
                    + 0.52 * noise(14 * u + curl, flow * 2) + 0.19 * noise(29 * u, flow * 3.7);
                const heat = 1.18 - y * 1.49 - abs(u) * (1.41 + 0.47 * y)
                    + (0.52 + y * 0.61) * turbulence;
                const k = 4 * floor(255 * clamp(heat));
                const p = 4 * (row * 200 + col);
                data[p] = palette[k];
                data[p + 1] = palette[k + 1];
                data[p + 2] = palette[k + 2];
                data[p + 3] = palette[k + 3] * clamp((1 - y) * 9) * clamp((1 - abs(x)) * 6);
            }
        }
        flame.putImageData(pixels, 0, 0);
    }

    function log(c, end, y, angle, length, warmth) {
        c.save();
        c.translate(end, y);
        c.scale(end < 0 ? 1 : -1, 1);
        c.rotate(angle);
        const bark = gradient(c, 0, -14, 0, 14, "#894232", "#51241f", "#392024", "#20151b");
        oval(c, length, 0, 10, 14, bark);
        c.fillStyle = bark;
        c.fillRect(0, -14, length, 28);
        c.globalAlpha = warmth;
        c.fillStyle = gradient(c, 0, -14, 0, 12, "#ffb338", "#e5480b55", "#fa401000");
        oval(c, length, 0, 10, 14, c.fillStyle);
        c.fillRect(0, -14, length, 26);
        c.globalAlpha = 1;
        for (let i = 0; i < 52; i++) {
            const x = random(i + length) * (length - 24), h = random(i + 312) * 25 - 12;
            line(c, x, h, x + 6 + 18 * random(i), h + sin(i), i % 3 ? "#210e164f" : "#ffa15d44", 0.6 + random(i));
        }
        for (let i = 0; i < 7; i++) {
            const x = 12 + i * 18 + random(i + end) * 10;
            const h = -11 + 11 * random(i + end);
            line(c, x, -13, x + 6, h, "#321011", 2);
            line(c, x + 6, h, x + 4, h + 5, "#321011", 1.4);
            c.globalAlpha = warmth;
            line(c, x, -14, x + 5, h, "#ffb124", 1.3);
            c.globalAlpha = 1;
        }
        oval(c, 0, 0, 11, 14, "#25141b");
        for (let i = 0; i < 6; i++) {
            oval(c, -1, 0, 9 - 1.45 * i, 12 - 1.9 * i, i % 2 ? "#653429" : "#aa613c");
        }
        line(c, 1, 3, 6, 9, "#402022", 1.3);
        c.restore();
    }

    // Local origin is the center of the kindling, shared with both props.
    function hearth(c, t, power, burst = 0) {
        const heat = sqrt(power);
        const light = heat * (0.89 + 0.06 * sin(t * 9) + 0.05 * sin(t * 15));
        glow(c, 0, 19, 149, 23, "#0c060d", 0.85);
        glow(c, 0, -76, 185, 123, "#ff540a", light * 0.45);
        glow(c, 0, 10, 146, 32, "#ff5b00", light);
        log(c, -77, -7, 0.06, 148, light);
        oval(c, 0, 0, 68, 13, "#331718");
        for (let i = 0; i < 45; i++) {
            const x = random(i) * 128 - 64, y = random(90 + i) * 15 - 9;
            c.globalAlpha = light * (0.7 + 0.3 * sin(t * 5 + i));
            oval(c, x, y, 2 + random(i + 3) * 5, 3, i % 3 ? "#ff5a06" : "#ffb21e");
        }
        c.globalAlpha = 1;
        if (power > 0) {
            fireField(t);
            const w = 228 * (0.32 + 0.68 * heat);
            const h = 200 * heat * (0.97 + 0.03 * sin(t * 5));
            glow(c, 0, -0.29 * h, w * 0.52, h * 0.52, "#ff7500", light * 0.86);
            c.globalAlpha = clamp(power * 10);
            c.drawImage(flame.canvas, -w / 2, 4 - h, w, h);
            c.globalAlpha = 1;
            for (let i = 0; i < 36; i++) {
                const life = (t * (0.37 + random(i) * 0.46) + random(i + 99)) % 1;
                const x = (random(i + 87) - 0.5) * 109 + 14 * sin(5 * life + i + t * 2);
                const y = -life * (115 + 91 * random(i + 260)) * heat;
                c.globalAlpha = clamp(heat * sin(life * PI) * 1.4);
                glow(c, x, y, 5, 6, "#ff5d04", 0.6);
                oval(c, x, y, 0.55 + random(i) * 0.6, 1 + 1.2 * random(i), "#ffbd53");
            }
            c.globalAlpha = 1;
            if (burst > 0 && burst < 1) sparks(c, 0, -8, burst, 115);
        }
        log(c, -84, 13, -0.18, 146, light);
        log(c, 80, 16, -0.16, 142, light);
        glow(c, 0, -8, 71, 23, "#ff7200", light * 0.7);
    }

    function sparks(c, x, y, progress, distance) {
        c.save();
        c.globalAlpha *= 1 - progress * progress;
        for (let i = 0; i < 22; i++) {
            const angle = (random(i) - 0.5) * 2.25;
            const r = distance * (0.5 + random(i + 83));
            const dx = r * sin(angle), dy = -r * cos(angle);
            const px = x + dx * progress, py = y + dy * progress + distance * progress ** 2 * 0.34;
            line(c, px, py, px + dx * 0.055, py + dy * 0.055, i % 2 ? "#ff9a20" : "#ffe983", 1.4);
        }
        c.restore();
    }


    function lighter(c, t) {
        const approach = ease(0.97, 1.68, t);
        const leave = ease(1.73, 2.26, t);
        if (leave === 1) return;
        c.save();
        c.translate(5 + 34 * (1 - approach) + 121 * leave,
                    -108 + 96 * approach + 30 * leave + 60 * (1 - ease(0, 0.42, t)));
        c.scale(1.34 - 0.55 * approach, 1.34 - 0.55 * approach);
        c.rotate(-0.12 - 0.99 * approach + 0.8 * leave);
        c.globalAlpha = 1 - leave;
        const brass = gradient(c, -16, 0, 39, 0, "#91411f", "#ffda82", "#cf7638", "#924322", "#ffbc64");
        const steel = gradient(c, -9, 0, 14, 0, "#685353", "#fff3da", "#a59184", "#493e43");
        shape(c, "M-10 23V0H14V23Z", steel, "#392632");
        for (let i = 0; i < 8; i++) oval(c, -6 + i % 4 * 5, 6 + floor(i / 4) * 8, 1.5, 1.9, "#362128");
        oval(c, 22, 11, 9, 9, "#49414a");
        for (let i = 0; i < 12; i++) {
            const a = i * tau / 12 + 4 * ease(0.6, 0.76, t);
            line(c, 22 + 6 * cos(a), 11 + 6 * sin(a), 22 + 9 * cos(a), 11 + 9 * sin(a), "#baa58c", 1.2);
        }
        oval(c, 22, 11, 4, 4, "#d3bda1");
        shape(c, "M-16 22H38V84Q38 92 30 92H-8Q-16 92 -16 84Z", brass, "#ffca7d");
        line(c, -12, 25, 34, 25, "#fff3b7");
        shape(c, "M11 69C-12 54 4 44 11 53C18 44 34 54 11 69Z", "#782c1e", "#ffdb92");
        c.save();
        c.translate(38, 21);
        c.rotate(2.54 * ease(0.29, 0.57, t) + 0.14 * sin(PI * ease(0.49, 0.63, t)));
        c.translate(-38, -21);
        shape(c, "M-16 20V-1Q-16 -10 -7 -10H29Q38 -10 38 -1V20Z", brass, "#ffcd86");
        c.restore();
        oval(c, 38, 21, 3, 3, "#f1ad65");
        c.translate(0, -1);
        c.rotate(approach * 1.04);
        if (t > 0.65 && t < 0.93) sparks(c, 5, 0, (t - 0.65) / 0.28, 36);
        const lit = ease(0.69, 0.86, t) * (1 - ease(1.75, 1.94, t));
        if (lit > 0) {
            c.scale(lit, lit * (1 + 0.06 * sin(t * 19)));
            glow(c, 0, -14, 61, 65, "#ff8a1c", 0.63);
            shape(c, "M0 1Q-18 -3 0 -40Q1 -31 7 -18Q14 0 0 1", gradient(c, 0, 0, 0, -38, "#79baff", "#ffef77", "#ff7000"));
            oval(c, 0, -10, 4.8, 10, "#fffbd9");
        }
        c.restore();
    }

    function bucket(c, t) {
        // Rotate about the lip so the stream stays attached throughout the pour.
        const exit = ease(1.56, 2.1, t);
        if (exit === 1) return;
        c.save();
        c.globalAlpha = 1 - exit;
        c.translate(56 + 56 * exit, -213 - 29 * exit - 29 * (1 - ease(0, 0.4, t)));
        c.rotate(-1.47 * (ease(0.18, 0.75, t) - ease(1.4, 1.89, t)));
        const metal = gradient(c, 0, 0, 86, 0, "#33415c", "#a4cadd", "#64809f", "#374462", "#7e9aac");
        shape(c, "M1 0L12 69Q43 77 74 69L85 0Z", metal, "#a9c1d3");
        shape(c, "M10 61Q43 69 76 61M3 10Q43 18 83 10", null, "#293652aa", 2);
        shape(c, "M2 2Q43 12 84 2", null, "#d5edff", 5);
        shape(c, "M43 24C35 75 -24 67 -12 12Q-9 2 0 2", null, "#8093ae", 3);
        oval(c, 43, 24, 5, 5, "#354764");
        oval(c, 43, 24, 3, 3, "#d7eaff");
        c.restore();
    }

    function water(c, t) {
        // A parcel travels from rim to coals in 380 ms. The tail follows
        // the same parabola after the bucket tips upright.
        const start = 0.53, stop = 1.46, flight = 0.38;
        const first = clamp((t - stop) / flight), last = clamp((t - start) / flight);
        if (last > first) {
            for (let i = 0; i < 8; i++) {
                c.beginPath();
                for (let j = 0; j <= 45; j++) {
                    const p = mix(first, last, j / 45);
                    const spread = (i - 3) * (1.6 + p * p * 2.1);
                    const wave = sin(30 * (t - p * flight) + i) * (1 + 2 * p)
                        + 2.5 * sin(24 * (t - p * flight)) * p;
                    c.lineTo(56 - 56 * p + spread + wave, -213 + 211 * p * p);
                }
                c.strokeStyle = i < 6 ? "#72c6ffaf" : "#e2f8ffca";
                c.lineWidth = i < 6 ? 5.8 : 1.5;
                c.lineCap = "round";
                c.stroke();
            }
            c.lineCap = "butt";
            if (last === 1) {
                glow(c, 0, -3, 41, 18, "#98deff", 0.78);
                for (let i = 0; i < 12; i++) {
                    const x = 33 * (random(i) - 0.5);
                    oval(c, x, -3 + sin(t * 29 + i) * 2, 3.8, 3, "#c5edffb0");
                }
            }
        }
        for (let i = 0; i < 70; i++) {
            const p = (t - start - flight - random(i) * (stop - start)) / 0.52;
            if (p < 0 || p > 1) continue;
            const x = (random(i + 501) - 0.5) * 207 * p;
            const y = -7 - 4 * p * (1 - p) * (13 + 39 * random(i + 403));
            c.globalAlpha = 1 - p * p;
            oval(c, x, y, 1.2, 2.4, "#afe6ff");
        }
        c.globalAlpha = 1;
    }

    function steam(c, t) {
        for (let i = 0; i < 27; i++) {
            const p = (t - 0.91 - random(i) * 0.91) / 1.18;
            if (p <= 0 || p >= 1) continue;
            const x = (random(80 + i) - 0.5) * (56 + 83 * p) + 12 * sin(6 * p + i);
            const y = -5 - p * (90 + 64 * random(i + 600));
            glow(c, x, y, 12 + 33 * p, 16 + 37 * p, "#cedee7", 0.31 * sin(PI * sqrt(p)));
        }
    }

    function drawTransition(c, t, lighting, strength) {
        c.translate(200, 314);
        if (lighting) {
            const power = ease(1.61, 2.29, t);
            hearth(c, t, power, (t - 1.67) / 0.75);
            glow(c, 3, -11, 51, 37, "#ffb72f", ease(1.35, 1.66, t) - ease(1.66, 1.9, t));
            lighter(c, t);
        } else {
            hearth(c, t, strength * (1 - ease(0.91, 1.46, t)));
            steam(c, t);
            bucket(c, t);
            water(c, t);
        }
    }


    // The ambient preview has a fixed cadence. Co-Breathe supplies its own
    // expansion from the session clock, including both still points.
    const lavender = {
        halo: "#a350ff", dust: "#cc98ff", spark: "#c18aff", center: "#d093ff", light: "#fff4ff",
        fill: ["#ecdaff85", "#9950e522", "#9454ec44", "#f1baff77"],
        edge: ["#f5cdff00", "#cfacff33", "#fae1ffcf"]
    };
    const seafoam = {
        halo: "#5bb8a6", dust: "#96e6d2", spark: "#7fe3cd", center: "#70d5bd", light: "#eafff8",
        fill: ["#d1fff585", "#289f9622", "#36b6a644", "#a1ffe677"],
        edge: ["#bbfff100", "#96f2e133", "#ddfff7cf"]
    };
    const seafoamLight = {
        ...seafoam, dust: "#238670", spark: "#338776",
        fill: ["#c2f7ed85", "#2699862b", "#279e9250", "#5bb8a685"],
        edge: ["#8de7d400", "#20877c55", "#187568b5"]
    };
    const petal = new Path2D("M0 15 C-22 -5 -58 -94 -6 -100 C47 -105 51 -15 0 15");

    function breathe(c, t, expansion, colors = lavender) {
        const phase = t % 10;
        const breath = expansion ?? (ease(0, 3.8, phase) - ease(4.4, 9.2, phase));
        const radius = 61 + 44 * breath;
        c.translate(200, 130);
        glow(c, 0, 0, 165, 130, colors.halo, 0.27 + 0.46 * breath);
        for (let i = 0; i < 72; i++) {
            const a = tau * random(i) + 0.05 * t;
            const r = (0.78 + random(i + 80) * 0.94) * (radius * 0.6 + 36);
            const x = r * cos(a), y = 0.75 * r * sin(a);
            c.globalAlpha = (0.5 + 0.4 * sin(1.6 * t + i)) * clamp((127 - abs(y)) / 18);
            oval(c, x, y, 0.45 + random(i + 31), 0.45 + random(i + 31), colors.dust);
            if (i % 6 === 0) glow(c, x, y, 5, 5, colors.spark);
        }
        c.globalAlpha = 1;
        for (let layer = 0; layer < 3; layer++) {
            c.save();
            const r = radius * (1 - 0.16 * layer);
            c.scale(r / 100, r / 100);
            c.rotate(0.12 * t + layer * (0.24 + breath * 0.46));
            c.fillStyle = gradient(c, 0, 0, 0, -100, ...colors.fill);
            c.strokeStyle = gradient(c, 0, 0, 0, -100, ...colors.edge);
            c.lineWidth = 0.95;
            for (let i = 0; i < 8; i++) {
                c.fill(petal);
                c.stroke(petal);
                c.rotate(tau / 8);
            }
            c.restore();
        }
        glow(c, 0, 0, radius * 0.77, radius * 0.77, colors.center);
        glow(c, 0, 0, radius * 0.54, radius * 0.54, colors.light, 0.45 + 0.55 * breath);
        glow(c, 0, 0, radius * 0.29, radius * 0.29, colors.light, 0.65 + 0.35 * breath);
    }

    // Signed distances let rising wax stretch into the pools and pinch off.
    // Use two staggered currents so there is always motion through the glass.
    const wax = surface(168, 258);
    const waxImage = wax.createImageData(wax.canvas.width, wax.canvas.height);
    function moltenWax(t, amber) {
        const drops = [];
        for (let i = 0; i < 8; i++) {
            const rising = i < 3;
            const p = rising ? (t / 15 + i / 3 + 0.27) % 1 : (t / 18 + i / 5 + 0.1) % 1;
            const y = mix(-26, 198, rising ? 1 - p : p);
            const r = [18, 14, 11, 7, 5, 10, 4, 8][i];
            const x = (rising ? -1 : 1) * (6 + 0.07 * y) + 6 * sin(t * 0.46 + 3 * i);
            const stretch = 1.03 + 0.17 * sin(t * 0.95 + i) + 0.28 * ease(40, 83, abs(y - 86));
            drops.push({ x, y, rx: r / stretch, ry: r * stretch });
        }

        const data = waxImage.data;
        for (let row = 0; row < waxImage.height; row++) {
            const y = row / 1.5;
            const drift = 2.4 * sin(0.07 * y + 0.87 * t) + 1.7 * sin(0.11 * y - 0.7 * t);
            // Skip glass margins and drops beyond the reach of the soft union.
            const edge = Math.max(0, floor((29 - y * 0.23) * 1.5));
            const nearby = drops.filter(drop => abs(y - drop.y) < drop.ry * (1 + 26 / drop.rx));
            for (let col = edge; col < waxImage.width - edge; col++) {
                const x = col / 1.5 - 56;
                let d = Math.min(y - 6 - 0.8 * drift + x * x / 110,
                                 154 - y + drift + x * x / 240);
                let gleam = 0;
                for (const drop of nearby) {
                    const dx = (x - drop.x - drift) / drop.rx;
                    const dy = (y - drop.y) / drop.ry;
                    const dist = (sqrt(dx * dx + dy * dy) - 1) * drop.rx;
                    const neck = Math.max(0, 1 - abs(d - dist) / 13);
                    d = Math.min(d, dist) - 3.25 * neck * neck;
                    const shine = 1 - 6 * ((dx + 0.46) ** 2 + (dy + 0.45) ** 2);
                    if (shine > 0) gleam = Math.max(gleam, shine * shine);
                }
                const p = (row * waxImage.width + col) * 4;
                const core = ease(1, -14, d);
                const rim = ease(2, 0, abs(d));
                const light = 0.46 * core + 0.22 * rim + 0.26 * gleam + 0.36 * y / 172;
                data[p] = 255;
                data[p + 1] = 44 + 104 * amber + light * 138;
                data[p + 2] = 16 + light * 42 + 40 * gleam;
                data[p + 3] = 255 * ease(1.1, -0.6, d) + 114 * ease(13, 0, d);
            }
        }
        wax.putImageData(waxImage, 0, 0);
    }

    function lava(c, t) {
        const amber = 0.5 - 0.5 * cos(tau * t / 60);
        c.translate(200, 32);
        glow(c, 0, 210, 130, 17, "#1e101c", 0.8);
        glow(c, 0, 103, 160, 122, "#ff471d", 0.5);
        glow(c, 0, 113, 121, 109, "#ffc043", amber * 0.52);
        const glass = "M-24 0H24L53 131Q57 149 45 172H-45Q-57 149 -53 131Z";
        c.save();
        c.clip(new Path2D(glass));
        shape(c, glass, gradient(c, 0, 0, 0, 172, "#40102a", "#300c30", "#651133", "#bc301a"));
        glow(c, 0, 142, 65, 145, "#ff5c0d", 0.35);
        moltenWax(t, amber);
        c.drawImage(wax.canvas, -56, 0, 112, 172);
        glow(c, 0, 168, 57, 24, "#ffec83", 0.9);
        for (let i = 0; i < 20; i++) {
            const y = 172 - (t * (3 + random(i) * 8) + random(i + 30) * 172) % 172;
            const x = (random(i + 110) - 0.5) * (38 + y / 3);
            oval(c, x, y, 0.7, 0.7, "#ffe9a15c");
        }
        shape(c, "M-21 0L-49 132Q-51 145 -43 159L-42 135L-15 0Z", gradient(c, 0, 0, 0, 163, "#ffedcc66", "#ffcba710", "#ffdfbd4d"));
        shape(c, "M-19 12L-28 56M-45 126L-47 135", null, "#fff7e8bb", 1.6);
        shape(c, "M21 0L51 134L48 155L17 0Z", "#fff7d729");
        c.restore();
        shape(c, glass, null, "#ffdbc299", 1.3);

        const metal = gradient(c, -51, 0, 51, 0, "#171522", "#4c4552", "#8d8386", "#423c47", "#211e2d", "#151322", "#66505a");
        const copper = gradient(c, -45, 0, 45, 0, "#995236", "#ffe2b5", "#b05a3a", "#ffc38e");
        shape(c, "M-26 2L-21 -19Q0 -25 21 -19L26 2Q0 6 -26 2", metal, "#afa0a3");
        shape(c, "M-26 1Q0 5 26 1", null, copper, 3);
        shape(c, "M-46 167Q0 173 46 167L34 194L51 210Q0 218 -51 210L-34 194Z", metal, "#806572");
        shape(c, "M-46 168Q0 174 46 168M-49 209Q0 216 49 209", null, copper, 2);
        shape(c, "M-34 194Q0 198 34 194", null, "#181624", 2);
        glow(c, 0, 168, 80, 16, "#ff7914", 0.66);
        oval(c, 0, 185, 2.3, 2.3, "#ffae4a");
        glow(c, 0, 185, 9, 8, "#ff681b");
    }

    const shore = 169;
    function pine(c, x, y, h, color) {
        c.fillStyle = color;
        c.beginPath();
        c.moveTo(x, y - h);
        for (const side of [1, -1]) {
            for (let j = 0; j < 8; j++) {
                const i = side === 1 ? j + 1 : 8 - j;
                const width = side * h * i * (0.016 + random(x + i) * 0.009);
                const base = y - h * (0.86 - i * 0.107);
                c.lineTo(x + width * (side === 1 ? 1 : 0.49), base);
                c.lineTo(x + width * (side === 1 ? 0.49 : 1), base - 0.043 * h);
            }
        }
        c.fill();
    }

    // Build the ridgelines, trees and cabin once per preview.
    function terrain(rain) {
        const c = surface(800, shore * 2);
        c.scale(2, 2);
        const peaks = [[-10, 72], [52, 116], [87, 95], [130, 127], [164, 114],
                       [190, 132], [244, 85], [271, 109], [304, 79], [385, 135], [410, 85]];
        for (let j = 1; j < peaks.length; j++) {
            const [left, a] = peaks[j - 1], [right, b] = peaks[j];
            const lit = b < a;
            const rock = gradient(c, 0, 86, 0, shore,
                rain ? (lit ? "#536d89" : "#364e69") : (lit ? "#436e8e" : "#162340"),
                rain ? "#92acbe" : "#2a4561");
            for (let x = left; x < right; x += 0.5) {
                const y = mix(a, b, (x - left) / (right - left)) + 10 * noise(x / 8, 1) + 4 * noise(x / 2, 8);
                c.fillStyle = rock;
                c.fillRect(x, y, 0.75, shore - y);
                if (!rain && y < 121) {
                    c.fillStyle = lit ? "#b4dcdfad" : "#799fc466";
                    c.fillRect(x, y, 0.75, (121 - y) * (0.23 + noise(x / 6, 18) * 0.46));
                }
            }
        }
        for (let i = 0; i < 3; i++) {
            const color = (rain ? ["#456581", "#273f57", "#102338"] : ["#192f47", "#101e35", "#080f21"])[i];
            c.fillStyle = color;
            for (let x = 0; x < 400; x++) {
                const hill = 19 * sin(x / 61 + i * 2) + 15 * noise(x / 43, 19 + i);
                const y = Math.min(shore, 144 + i * 12 + hill * (1 - i * 0.35));
                c.fillRect(x, y, 1, shore - y);
                if (x % 2 === 0) pine(c, x, y + 1, 3 + random(x + 70 * i) * (4 + i * 4), color);
            }
        }
        for (let i = 0; i < 55; i++) {
            const x = 103 * random(i);
            pine(c, i % 2 ? x : 400 - x, shore, (25 + random(300 + i) * 76) * (1 - x / 145), "#091729");
        }
        if (rain) {
            c.fillStyle = "#142338";
            c.fillRect(88, 162, 89, 7);
            shape(c, "M110 162V150L121 138L134 150V162Z", "#372835");
            shape(c, "M134 162V150L121 138H144L156 150V162Z", "#241f31");
            shape(c, "M106 151L121 136L137 151H159L145 136H121", "#162233", "#7691a4", 1.2);
            for (const x of [117, 138, 147]) {
                glow(c, x + 2, 154, 19, 20, "#ff902f", 0.64);
                c.fillStyle = "#ffe4a0";
                c.fillRect(x, 151, 4, 7);
            }
        }
        return c.canvas;
    }

    function nightSky(c, rain) {
        c.fillStyle = rain
            ? gradient(c, 0, 0, 0, shore, "#111d34", "#416383", "#abcad8", "#6388a6")
            : gradient(c, 0, 0, 0, shore, "#070d29", "#142451", "#285679", "#baafcc");
        c.fillRect(0, 0, 400, shore);
        if (rain) {
            for (let i = 0; i < 62; i++) {
                const x = 400 * random(i), y = 10 + 84 * random(i + 180);
                glow(c, x, y, 34 + random(i + 75) * 86, 12 + random(i + 30) * 22,
                     i % 3 ? "#172c4b" : "#89abc9", 0.29);
            }
        } else {
            for (let i = 0; i < 270; i++) {
                const x = 400 * random(i), y = 135 * random(i + 701);
                const size = 0.2 + 0.76 * random(i + 33);
                oval(c, x, y, size, size, "#e5faffb0");
                if (i % 10 === 0) glow(c, x, y, 4, 4, "#d9faff", 0.55);
            }
        }
    }

    // Each column is a vertical ray, with a bright folded hem fading into
    // violet at altitude. One continuous bitmap avoids seams between rays.
    const lights = surface(400, 145);
    const skyImage = lights.createImageData(400, 145);
    function aurora(c, t) {
        const data = skyImage.data;
        const hue = 0.5 + 0.35 * sin(tau * t / 45) + 0.15 * sin(tau * t / 17.3 + 1.3);
        const drift = t * 0.47;
        for (let x = 0; x < 400; x++) {
            const u = x / 54;
            const fold = u + 0.42 * sin(2.7 * u + drift) + 0.21 * cos(4 * u - drift);
            const hem = 71 + 23 * sin(fold - 0.5 * drift) + 4 * sin(4 * fold + drift);
            const veil = 87 + 19 * sin(u + 1.8 + drift) + 8 * cos(u * 3 - drift);
            const strength = 0.72 + 0.21 * sin(fold * 4 + drift) + 0.25 * noise(x / 3 - t, drift);
            const height = 41 + 27 * cos(u * 1.7 - drift) + 25 * strength;
            const blue = clamp(hue * 0.88 + 0.24 * sin(u + drift));
            for (let y = 0; y < 145; y++) {
                const above = hem - y;
                const band = ease(-5, 3, above) * (1 - ease(0, height, above)) * strength;
                const back = ease(-7, 5, veil - y) * ease(58, 0, veil - y) * 0.55;
                const edge = clamp(1 - abs(above - 2) / 7);
                const violet = ease(4, height * 0.74, above);
                const k = (y * 400 + x) * 4;
                data[k] = 16 + 102 * violet + 31 * edge + 83 * back;
                data[k + 1] = 233 - 155 * violet - 86 * blue + edge * 35;
                data[k + 2] = 90 + 115 * blue + 146 * violet + 87 * back;
                data[k + 3] = 242 * clamp(band + back + edge * 0.22);
            }
        }
        lights.putImageData(skyImage, 0, 0);
        c.save();
        c.globalCompositeOperation = "screen";
        c.drawImage(lights.canvas, 0, 0);
        c.restore();
    }

    function rainfall(c, t) {
        // Each drop and its ripple share an impact point and clock.
        for (let i = 0; i < 270; i++) {
            const near = random(730 + i);
            const phase = t * (0.74 + near * 1.43) + random(i);
            const life = phase % 1;
            const x = 408 * random(i + 370 + floor(phase) * 197);
            const y = shore + 90 * random(i + 193);
            if (life < 0.74) {
                const h = (0.74 - life) * 360;
                const length = 3 + 13 * near;
                c.globalAlpha = 0.15 + near * 0.39;
                line(c, x + h * 0.14, y - h, x + (h + length) * 0.14, y - h - length, "#c6e7ff", 0.35 + 0.53 * near);
            } else {
                const p = (life - 0.74) / 0.26;
                c.globalAlpha = 0.65 * (1 - p);
                c.beginPath();
                c.ellipse(x, y, 12 * p, 2.6 * p, 0, 0, tau);
                c.strokeStyle = "#b2d9ff";
                c.lineWidth = 0.8;
                c.stroke();
            }
        }
        c.globalAlpha = 1;
    }

    function clearSky(c, { color, elevation, evening }) {
        // The middle of the gradient is the actual lamp color. Soften the
        // horizon and darken the zenith without changing the time of day.
        c.fillStyle = color;
        c.fillRect(0, 0, 400, shore);
        c.fillStyle = gradient(c, 0, 0, 0, shore, "#08153760", "#00000000", "#ffddaf47");
        c.fillRect(0, 0, 400, shore);
        if (elevation < -5) {
            c.globalAlpha = ease(-5, -15, elevation);
            for (let i = 0; i < 160; i++) {
                const x = 400 * random(i), y = 140 * random(i + 701);
                const size = 0.25 + 0.65 * random(i + 33);
                oval(c, x, y, size, size, "#e5faffca");
            }
            c.globalAlpha = 1;
        }
        const x = mix(145, 255, evening);
        const y = 133 - 73 * ease(-4, 45, elevation);
        glow(c, x, y, 119, 64, "#ffdd93", ease(-10, 0, elevation) * 0.7);
        if (elevation > -1) {
            glow(c, x, y, 45, 45, "#ffffdf", 0.74);
            oval(c, x, y, 10, 10, "#fff9dc");
        }
    }

    function landscape(rain, skyAtLocation) {
        const sky = surface(800, 2 * shore);
        sky.scale(2, 2);
        if (!skyAtLocation) nightSky(sky, rain);
        let skyMinute;
        const mountains = terrain(rain);
        const view = surface(800, 2 * shore);
        view.scale(2, 2);
        return (c, t) => {
            if (skyAtLocation && skyMinute !== floor(Date.now() / 30000)) {
                skyMinute = floor(Date.now() / 30000);
                clearSky(sky, skyAtLocation());
            }
            view.drawImage(sky.canvas, 0, 0, 400, shore);
            if (rain) {
                const phase = (t + 8) % 16;
                const pulse = ease(0, 0.32, phase) - ease(0.32, 1.1, phase);
                glow(view, 245, 69, 176, 79, "#c3deff", pulse * 0.57);
            } else if (!skyAtLocation) aurora(view, t);
            const offset = skyAtLocation ? 35 : 0;
            view.drawImage(mountains, 0, offset, 400, shore - offset);
            c.drawImage(view.canvas, 0, 0, 400, shore);
            // Reflect the actual sky in displaced horizontal slices.
            c.fillStyle = gradient(c, 0, shore, 0, 260, rain ? "#567995" : "#163452", "#080f23");
            c.fillRect(0, shore, 400, 260 - shore);
            for (let j = 0; j < 260 - shore; j++) {
                const wave = noise(j * 0.36, t * 1.9) * (6 + 0.38 * j);
                const source = shore - 2 - j * 1.47 + 3 * sin(2.1 * j - 2 * t);
                c.globalAlpha = 0.48 + noise(j, t * 1.7) * 0.35;
                c.drawImage(view.canvas, 0, source * 2, 800, 3, wave, shore + j, 400, 1);
            }
            c.globalAlpha = 1;
            if (rain) rainfall(c, t);
        };
    }

    const reduced = matchMedia("(prefers-reduced-motion: reduce)");
    const overlay = document.getElementById("bonfireOverlay");
    const ambient = document.getElementById("ambientCanvas");
    const bonfire = document.getElementById("bonfireCanvas");

    function paint(canvas, scene, t) {
        const c = canvas.getContext("2d");
        c.save();
        c.clearRect(0, 0, canvas.width, canvas.height);
        c.scale(2, 2);
        scene(c, t);
        c.restore();
    }

    // Only run a preview while its canvas is visible. Reduced motion gets
    // a still illustration, refreshed when the bonfire changes stage.
    function animate(canvas, scene, stillInterval = 0) {
        let frame, stillTimer, last, elapsed = 0;
        function loop(now) {
            if (last === undefined || now - last >= 1000 / 30 - 1) {
                if (last !== undefined) elapsed += Math.min(0.1, (now - last) / 1000);
                last = now;
                paint(canvas, scene, elapsed);
            }
            if (!reduced.matches) frame = requestAnimationFrame(loop);
            else if (canvas === bonfire) stillTimer = setTimeout(refresh, 1000);
            else if (stillInterval) stillTimer = setTimeout(refresh, stillInterval);
        }
        function pause() {
            cancelAnimationFrame(frame);
            clearTimeout(stillTimer);
        }
        function refresh() {
            pause();
            last = undefined;
            if (canvas.getClientRects().length) loop(performance.now());
        }
        const observer = new IntersectionObserver(([entry]) => {
            if (entry.isIntersecting) refresh();
            else pause();
        });
        observer.observe(canvas);
        reduced.addEventListener("change", refresh);
        refresh();
        return () => {
            pause();
            observer.disconnect();
            reduced.removeEventListener("change", refresh);
        };
    }

    let ambientStop, bonfireStop;
    function stopAmbient() {
        ambientStop?.();
        ambientStop = null;
    }

    function startAmbient(mode, skyAtLocation) {
        stopAmbient();
        ambient.classList.toggle("landscape", mode === "RAIN" || mode === "AURORA" || mode === "SKY");
        if (mode === "FIRE") {
            ambientStop = animate(ambient, (c, t) => {
                c.translate(200, 211);
                hearth(c, t, 0.8);
            });
        } else if (mode === "BREATH") ambientStop = animate(ambient, breathe);
        else if (mode === "LAVA") ambientStop = animate(ambient, lava);
        else if (mode === "SKY") ambientStop = animate(ambient, landscape(false, skyAtLocation), 30000);
        else ambientStop = animate(ambient, landscape(mode === "RAIN"));
    }

    function stopBonfire() {
        bonfireStop?.();
        bonfireStop = null;
    }

    function startBonfire(strength, lastFlare) {
        stopBonfire();
        let power = strength(), flare = lastFlare(), burstAt = -1, last = 0;
        bonfireStop = animate(bonfire, (c, t) => {
            const target = strength();
            if (flare !== lastFlare()) {
                flare = lastFlare();
                burstAt = t;
            }
            power = reduced.matches ? target : mix(power, target, 1 - Math.exp(-7 * (t - last)));
            last = t;
            c.translate(200, 211);
            hearth(c, t, power, (t - burstAt) / 0.82);
        });
    }

    let transitionFrame, impactTimer, endTimer;
    function cancelTransition() {
        cancelAnimationFrame(transitionFrame);
        clearTimeout(impactTimer);
        clearTimeout(endTimer);
        overlay.hidden = true;
    }

    function transition(kind, onImpact, strength = 0.75) {
        cancelTransition();
        if (reduced.matches) {
            onImpact();
            return;
        }
        const lighting = kind === "ignite";
        const duration = lighting ? 2.94 : 2.81;
        const start = performance.now();
        const canvas = overlay.querySelector("canvas");
        const scene = (c, t) => drawTransition(c, t, lighting, strength);
        function loop(now) {
            const t = Math.max(0, (now - start) / 1000);
            overlay.style.opacity = ease(0, 0.22, t) - ease(duration - 0.45, duration, t);
            paint(canvas, scene, t);
            transitionFrame = requestAnimationFrame(loop);
        }
        // Commit exactly once, even if the browser suspends animation frames.
        impactTimer = setTimeout(onImpact, lighting ? 1670 : 1460);
        endTimer = setTimeout(cancelTransition, duration * 1000);
        overlay.hidden = false;
        loop(start);
    }

    function paintBreath(canvas, elapsed, level) {
        const colors = document.documentElement.dataset.theme === "light" ? seafoamLight : seafoam;
        const progress = reduced.matches ? .65 : clamp((level - .4) / .6);
        paint(canvas, (c, t) => breathe(c, t, progress, colors), reduced.matches ? 0 : elapsed);
    }

    return { startAmbient, stopAmbient, startBonfire, stopBonfire, transition, cancelTransition, paintBreath };
})();
