// node --test tools/breathe.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const start = 1800000000000;
const read = file => fs.readFileSync(path.join(__dirname, "../docs/my", file));
const scripts = ["script.js", "breathe.js"].map(file => new vm.Script(read(file).toString(), { filename: file }));

function phone(delimiter = "/", device = "A") {
    const noop = () => {};
    const elements = new Map(), storage = new Map(), timers = new Map();
    let time = start;
    function element(key) {
        if (!elements.has(key)) {
            const children = [];
            elements.set(key, {
                style: { setProperty: noop }, dataset: {}, children, setAttribute: noop, getClientRects: () => [],
                appendChild: child => children.push(child),
                classList: { contains: () => false, toggle: noop }, append: child => children.push(child),
                querySelector: selector => element(key + selector),
                querySelectorAll: () => [element(key + "-"), element(key + "+")],
                showModal() { this.open = true; }, close() { this.open = false; }
            });
        }
        return elements.get(key);
    }
    const sent = [], sounds = [], handlers = {}, visibilityHandlers = [];
    const client = {
        connected: true, subscribe: noop, on(key, fn) { handlers[key] = fn; },
        publish(topic, payload, opts) { sent.push({ topic, payload, ...opts }); }
    };
    const ctx = vm.createContext({
        window: {
            addEventListener: noop,
            AudioContext: class {
                state = "running";
                get currentTime() { return (time - start) / 1000; }
                resume() {}
                decodeAudioData(name) { return name; }
                createBufferSource() {
                    return { connect: noop, start(at) { this.at = at; sounds.push(this); }, stop() { this.stopped = true; } };
                }
            }
        },
        // Simulate the deployed loader running after DOMContentLoaded.
        document: {
            readyState: "complete", getElementById: element, createElement: () => element("node" + elements.size),
            addEventListener(name, fn) { if (name === "visibilitychange") visibilityHandlers.push(fn); }
        },
        navigator: {}, crypto, delimiter, device, atob, btoa, mqtt: { connect: () => client },
        performance: { now: () => time - start }, Date: { now: () => time },
        localStorage: { getItem: key => storage.get(key), setItem: (key, v) => storage.set(key, v) },
        requestAnimationFrame: noop, cancelAnimationFrame: noop, clearInterval: noop,
        setTimeout(fn, delay) { timers.set(fn, delay); return fn; }, clearTimeout(fn) { timers.delete(fn); },
        fetch: async url => ({ ok: true, arrayBuffer: () => url })
    });
    for (const script of scripts) script.runInContext(ctx);
    const run = code => vm.runInContext(code, ctx);
    run(`
        showToast = switchTab = setDashboardSignalsMode = updateGroupTileStatusUI = updateStatusUI = applySettingsToUI =
            startPomodoroCountdown = startPomodoroCanvas = stopPomodoroCanvas = setPomodoroModeUI = () => {};
        const uid = encodeUID("test", "pair", "demo", device, delimiter);
        localStorage.setItem("ll_uid", uid);
        const state = ensureAccountMqttClient(uid);
        mqttClient = state.client;
        state.myLampOnline = state.partnerLampOnline = true;
        state.mySupLampOnline = state.partnerSupLampOnline = true;
    `);
    return { run, element, sent, sounds, api: run("CoBreathe"),
        deliver: payload => handlers.message(run('connectionsTopic(delimiter,"pair")'), payload),
        setHidden(hidden) {
            ctx.document.hidden = hidden;
            for (const fn of visibilityHandlers) fn();
        },
        advance(ms) { time += ms; },
        timers(delay) {
            for (const [fn, timeout] of [...timers]) if (timeout === delay) { timers.delete(fn); fn(); }
        }
    };
}

test("a late-loaded Co-Breathe button opens the setup for any reported version", () => {
    for (const version of ["1.0.8-beta.2", "1.0.0", null]) {
        const p = phone();
        p.run(`mySettings.fwVersion = state.fwVersion = ${JSON.stringify(version)}; renderConnections()`);
        const button = p.element("connectionsGrid").children.find(b => b.dataset.id === "breathe");
        assert.ok(button && !button.hidden && !button.disabled);
        button.onclick();
        assert.equal(p.element("breathSetup").open, true);
        assert.equal(p.element("breathPresets").children.length, 4);
        assert.equal(p.element("breathSteps").children.length, 4);
        assert.equal(typeof p.element("startBreath").onclick, "function");
    }
});

test("Living Sky requires a location even when the reported version is stale", () => {
    const p = phone();
    p.run('mySettings.fwVersion = "1.0.0"; skyEditor = {}; updateSkySaveState()');
    assert.equal(p.element("saveAmbient").disabled, true);
    p.run('skyDraft = { skyLatitude: 42, skyLongitude: -74 }; updateSkySaveState()');
    assert.equal(p.element("saveAmbient").disabled, false);
});

test("phase boundaries, late joins, optional holds, expiry and payload validation", () => {
    const { api } = phone();
    const s = api.parse(`BREATHE:${start}:8:3:1:7:2`, start);
    for (const [ms, phase, level, next] of [
        [-1000, -1, .4, 0], [0, 0, .4, 3000], [1500, 0, .7, 3000], [3000, 1, 1, 4000],
        [4000, 2, 1, 11000], [7500, 2, .7, 11000], [11000, 3, .4, 13000], [13000, 0, .4, 16000]
    ]) {
        const f = api.frame(s, start + ms);
        assert.equal(f.phase, phase);
        assert.ok(Math.abs(f.level - level) < 1e-6);
        assert.equal(f.next, start + next);
    }
    assert.equal(api.frame(s, start + 7 * s.cycle + 3200).round, 8);
    assert.equal(api.frame(s, s.end), null);
    assert.equal(api.parse(s.payload, s.end).mode, "idle");
    assert.equal(api.parse(s.payload, start - 16000).mode, "idle");
    const relaxed = api.parse(`BREATHE:${start}:180:4:0:6:0`, start);
    assert.equal(api.frame(relaxed, start + 4000).phase, 2);
    assert.equal(api.frame(relaxed, start + 10000).phase, 0);
    for (const invalid of ["0:4:4:4:4", "1:1:0:4:0", "1:4:0:0:0", "1:4:16:4:0", "181:4:0:6:0",
        "1:4:4:4", "1:4:4:4:4:", "1:3:-1:6:1"]) assert.equal(api.parse(`BREATHE:${start}:${invalid}`, start), null);
});

for (const [device, delimiter, topic] of [["A", "/", "linkedlamp/connections"], ["B", "_", "pair/f/ll_connections"]]) {
    test("start waits for four clocks, voice follows custom phases, echo and stop on " + topic, async () => {
        const p = phone(delimiter, device);
        p.api.open();
        p.element("breathPresets").children[0].onclick();
        p.element("breathSteps").children[0].querySelectorAll()[1].onclick();
        p.element("breathVoicePref").checked = true;
        const starting = p.element("startBreath").onclick();
        const probe = p.sent[0];
        assert.equal(probe.topic, topic);
        assert.equal(probe.retain, false);
        const id = probe.payload.split(":")[1];
        for (const lamp of ["A", "B", "B2", "B2"]) p.deliver(`BCLK!:${id}:${lamp}:${start + 350}`);
        assert.equal(p.sent.length, 1);
        p.deliver(`BCLK!:${id}:A2:${start + 350}`);
        await starting;
        const payload = `BREATHE:${start + 3350}:11:5:4:4:4`;
        const timing = `BTIME:${start + 350}:${start + 3350}:${start + 350}:${parseInt(id, 16)}:0:0:0:0`;
        assert.deepEqual(p.sent[1], { topic, payload: timing, qos: 0, retain: false });
        assert.deepEqual(p.sent[2], { topic, payload, qos: 1, retain: true });
        const session = p.run("activeBreath");
        p.deliver(payload);
        assert.equal(p.run("activeBreath"), session);
        p.run('sendSignal("#00ff00"); handleGroupTileTap(uid); handleGroupPresetTap(uid, {})');
        assert.equal(p.sent.length, 3);
        for (let t = 300; t < 19500; t += 300) { p.advance(300); p.timers(300); }
        assert.deepEqual(p.sounds.map(s => [s.buffer, s.at]), [
            ["audio/in.wav", 3], ["audio/hold.wav", 8], ["audio/out.wav", 12],
            ["audio/hold.wav", 16], ["audio/in.wav", 20]
        ]);
        p.run("CoBreathe.stop(uid)");
        assert.equal(p.sent[3].payload, "OFF");
        assert.equal(p.run("activeBreath"), null);
        assert.ok(p.sounds.every(s => s.stopped));
    });
}

function probeId(packet) {
    return parseInt(packet.payload.split(":")[1], 16);
}

function reply(p, readings) {
    const [command, id, target] = p.sent.at(-1).payload.split(":");
    assert.equal(command, "BCLK?");
    assert.equal(target, "*");
    for (const [lamp, value] of Object.entries(readings)) p.deliver(`BCLK!:${id}:${lamp}:${value}`);
}

async function waitForClock(p) {
    p.advance(1500);
    p.timers(1500);
    await new Promise(setImmediate);
}

test("local guidance requests playback before Web Audio starts and restores it after stopping", async () => {
    const p = phone();
    p.run(`
        navigator.audioSession = { type: "auto" };
        const audioTypes = [];
        window.AudioContext = class extends window.AudioContext {
            constructor() { super(); audioTypes.push(navigator.audioSession.type); }
            resume() { audioTypes.push(navigator.audioSession.type); }
        };
    `);
    p.api.open();
    assert.equal(p.run("navigator.audioSession.type"), "auto");
    p.element("breathVoicePref").checked = true;
    const pending = p.element("startBreath").onclick();
    assert.deepEqual([...p.run("audioTypes")], ["playback", "playback"]);
    reply(p, { A: start, B: start, A2: start, B2: start });
    await pending;
    p.element("breathSetup").onclose();
    assert.equal(p.run("navigator.audioSession.type"), "playback");
    p.setHidden(true);
    assert.equal(p.run("navigator.audioSession.type"), "auto");
    p.setHidden(false);
    await new Promise(setImmediate);
    assert.equal(p.run("navigator.audioSession.type"), "playback");
    p.api.stop(p.run("uid"));
    assert.equal(p.run("navigator.audioSession.type"), "auto");
});

test("a remote session only requests playback when this phone enables guidance", async () => {
    const p = phone();
    p.run('navigator.audioSession = { type: "ambient" }');
    p.deliver(`BREATHE:${start + 1000}:3:4:0:6:0`);
    assert.equal(p.run("navigator.audioSession.type"), "ambient");
    const voice = p.element("breathAudio");
    voice.checked = true;
    await voice.onchange();
    assert.equal(p.run("navigator.audioSession.type"), "playback");
    assert.equal(p.sounds[0].buffer, "audio/in.wav");
    voice.checked = false;
    await voice.onchange();
    assert.equal(p.run("navigator.audioSession.type"), "ambient");
    assert.ok(p.sounds[0].stopped);
    voice.checked = true;
    await voice.onchange();
    p.deliver("OFF");
    assert.equal(p.run("navigator.audioSession.type"), "ambient");
});

test("cancelled and failed starts release the playback setting", async () => {
    for (const cancel of [true, false]) {
        const p = phone();
        p.run('navigator.audioSession = { type: "auto" }');
        if (!cancel) p.run("fetch = async () => ({ ok: false })");
        p.api.open();
        p.element("breathVoicePref").checked = true;
        const pending = p.element("startBreath").onclick();
        assert.equal(p.run("navigator.audioSession.type"), "playback");
        if (cancel) {
            p.api.close();
            p.element("breathSetup").onclose();
            assert.equal(p.run("navigator.audioSession.type"), "auto");
        }
        reply(p, { A: start, B: start, A2: start, B2: start });
        await pending;
        assert.equal(p.run("navigator.audioSession.type"), "auto");
        assert.equal(p.run("activeBreath"), null);
    }
});

test("a rejected audio session change still allows normal Web Audio cues", async () => {
    const p = phone();
    p.run('navigator.audioSession = { get type() { return "auto" }, set type(value) { throw new Error("unsupported") } }');
    p.deliver(`BREATHE:${start + 1000}:3:4:0:6:0`);
    p.element("breathAudio").checked = true;
    await p.element("breathAudio").onchange();
    assert.equal(p.sounds[0].buffer, "audio/in.wav");
    p.deliver("OFF");
});

for (const corrected of [false, true]) {
    test("a 293 ms spread requests one NTP refresh and starts with " + (corrected ? "corrected clocks" : "persistent skew"), async () => {
        const p = phone();
        p.run("state.partnerSupLampOnline = false");
        p.api.open();
        const pending = p.element("startBreath").onclick();
        reply(p, { B: start, A: start + 293, A2: start + 197 });
        await new Promise(setImmediate);
        assert.equal(p.sent[1].payload, "BNTP");
        await waitForClock(p);
        const now = start + 1500;
        reply(p, corrected ? { B: now + 355, A: now + 350, A2: now + 349 } :
            { B: now, A: now + 292, A2: now + 320 });
        await pending;
        const sent = now + (corrected ? 350 : 0);
        assert.equal(p.sent[3].payload, `BTIME:${sent}:${sent + 3000}:${sent}:${probeId(p.sent[2])}:0:0:0:0`);
        assert.equal(p.sent[4].payload, `BREATHE:${sent + 3000}:18:4:0:6:0`);
        assert.deepEqual(p.sent.map(packet => packet.retain), [false, false, false, false, true]);
        assert.equal(p.run("activeBreath.epoch"), sent + 3000);
        assert.equal(p.element("breathError").hidden, true);
    });
}

test("distant lamps get individual delay estimates and the same future start", async () => {
    const p = phone();
    p.api.open();
    const pending = p.element("startBreath").onclick();
    let elapsed = 0;
    for (const [lamp, trip] of [["A", 20], ["A2", 120], ["B2", 860], ["B", 1200]]) {
        p.advance(trip - elapsed);
        elapsed = trip;
        reply(p, { [lamp]: start + trip / 2 });
    }
    await pending;
    assert.equal(p.sent[1].payload, `BTIME:${start + 1200}:${start + 4200}:${start}:${probeId(p.sent[0])}:10:600:60:430`);
    assert.equal(p.sent[2].payload, `BREATHE:${start + 4200}:18:4:0:6:0`);
    assert.equal(p.run("activeBreath.epoch"), start + 4200);
});

test("missing or unset clocks cannot block a start, even if the second check times out", async () => {
    const p = phone();
    p.api.open();
    const pending = p.element("startBreath").onclick();
    p.advance(100);
    reply(p, { A: 0, B: start + 500 });
    p.advance(1400);
    p.timers(1500);
    await new Promise(setImmediate);
    assert.equal(p.sent[1].payload, "BNTP");
    await waitForClock(p);
    await waitForClock(p);
    await pending;
    assert.equal(p.sent[3].payload, `BTIME:${start + 4500}:${start + 7500}:${start + 3000}:${probeId(p.sent[2])}:50:50:0:0`);
    assert.equal(p.run("activeBreath.epoch"), start + 7500);
});

test("closing setup while NTP is refreshing cancels the start", async () => {
    const p = phone();
    p.api.open();
    const pending = p.element("startBreath").onclick();
    reply(p, { A: 0, B: 0, A2: 0, B2: 0 });
    await new Promise(setImmediate);
    assert.equal(p.sent[1].payload, "BNTP");
    p.api.close();
    await waitForClock(p);
    await pending;
    assert.equal(p.sent.length, 2);
    assert.equal(p.run("activeBreath"), null);
});

test("offline partner or night mode still prevents starting", async () => {
    const p = phone();
    p.api.open();
    p.run("state.partnerLampOnline = false");
    await p.element("startBreath").onclick();
    assert.match(p.element("breathError").textContent, /online/);
    p.run("state.partnerLampOnline = true; isLampInNightMode = () => true");
    await p.element("startBreath").onclick();
    assert.match(p.element("breathError").textContent, /Night Mode/);
    assert.equal(p.sent.length, 0);
});

test("rejoining stays silent, replacement, night stop and natural expiry are local", () => {
    const p = phone();
    const payload = `BREATHE:${start}:3:4:0:6:0`;
    p.advance(6000);
    p.deliver(payload);
    assert.equal(p.element("breathInstruction").textContent, "Breathe out");
    assert.equal(p.element("breathAudio").checked, false);
    p.deliver(`POMO:${start}:60:25:5`);
    assert.equal(p.run("activeBreath"), null);
    p.deliver(payload);
    assert.equal(p.run("pomodoroState.active"), false);
    p.deliver("OFF:NIGHT");
    assert.equal(p.run("activeBreath"), null);
    p.deliver(payload);
    p.advance(24000);
    p.timers(1000);
    p.deliver(payload);
    assert.equal(p.run("activeBreath"), null);
    assert.ok(p.sent.every(packet => !packet.retain));
});

test("bundled mono PCM cues fit even the shortest permitted phases", () => {
    for (const name of ["in", "hold", "out"]) {
        const wav = read(`audio/${name}.wav`);
        assert.equal(wav.toString("ascii", 8, 12), "WAVE");
        assert.equal(wav.readUInt16LE(20), 1);
        assert.equal(wav.readUInt16LE(22), 1);
        const seconds = wav.readUInt32LE(wav.indexOf("data") + 4) / wav.readUInt32LE(28);
        assert.ok(seconds > .4 && seconds < (name === "hold" ? 1 : 2));
    }
});
