// Run with node --test tools/groups.test.cjs. Use the actual dashboard handlers
// with a deterministic clock, retained replays and a separate account per phone.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const PresetSharing = require("../docs/my/preset-sharing.js");
const script = new vm.Script(fs.readFileSync(path.join(__dirname, "../docs/my/script.js"), "utf8"));
const owners = [..."ABCDE"];
const keys = owners.flatMap(id => [id, id + "2"]);

function phone(device = "A", delimiter = "/", denyFeedFilter = false) {
    let now = 1800000000000, token = 16;
    const prefix = delimiter === "/" ? "demo/linkedlamp/" : "demo/f/ll_";
    const topic = (id, key) => prefix + id + delimiter + key;
    const noop = () => {};
    const timers = new Map(), storage = new Map(), packets = [], filters = new Set();
    const readers = [];
    const subtitle = { classList: { add: noop, remove: noop, contains: () => false } };
    const dialog = { showModal() { this.open = true; }, close() { this.open = false; } };
    const client = {
        connected: true, handlers: {},
        on(event, fn) { this.handlers[event] = fn; },
        subscribe(topics, options, cb) {
            const list = [topics].flat();
            const allowed = filter => !denyFeedFilter || !filter.endsWith("/f/+");
            for (const filter of list) if (allowed(filter)) filters.add(filter);
            assert.ok(filters.size <= 10);
            cb?.(null, list.map(topic => ({ topic, qos: allowed(topic) ? 1 : 128 })));
        },
        unsubscribe(topics) { for (const filter of [topics].flat()) filters.delete(filter); },
        publish(topic, payload, opts, cb) { packets.push({ topic, payload, ...opts }); cb?.(); }
    };
    const ctx = vm.createContext({
        atob, btoa, PresetSharing, device, delimiter, Date: class extends Date { static now() { return now; } },
        crypto: { getRandomValues: () => [token++] },
        setTimeout(fn, delay) { timers.set(fn, now + delay); return fn; },
        clearTimeout(fn) { timers.delete(fn); }, clearInterval: noop,
        document: {
            getElementById: id => ({ signalSubtitle: subtitle, upgradePrompt: dialog })[id] || null,
            querySelector: () => null
        },
        window: { addEventListener: noop }, mqtt: { connect: (_, options) => {
            if (!/-r\d+$/.test(options.clientId)) return client;
            const reader = {
                connected: true, handlers: {}, filters: new Set(), on: client.on,
                subscribe(topics, opts, callback) {
                    for (const t of topics) this.filters.add(t);
                    assert.ok(this.filters.size <= 10);
                    callback(null, topics.map(topic => ({ topic, qos: 1 })));
                },
                removeAllListeners() { this.handlers = {}; },
                end() { this.connected = false; }
            };
            readers.push(reader);
            return reader;
        } },
        localStorage: {
            getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v),
            removeItem: k => storage.delete(k)
        }
    });
    script.runInContext(ctx);
    const run = code => vm.runInContext(code, ctx);
    run(`
        updateGroupTileDetails = updateGroupTileStatusUI = updateStatusUI = applySettingsToUI =
            renderPresets = updateGroupTilePresets = showToast = updateLampOffButton = () => {};
        const uid = encodeUID("local", "demo", "dummy", device, delimiter);
        localStorage.setItem("ll_uid", uid);
        myDeviceId = device; mqtt_user = "demo"; mqtt_delimiter = delimiter;
        const state = ensureAccountMqttClient(uid);
        mqttClient = state.client;
        mqttClient.handlers.connect();
    `);
    function deliver(topic, data, retain = false) {
        client.handlers.message(topic, typeof data === "string" ? data : JSON.stringify(data), { retain });
    }
    function join(ids) {
        for (const id of ids) {
            deliver(topic(id, "status"), "ONLINE:pcb:2.0.0", true);
            if (id.length === 1) deliver(topic(id, "settings"), { ownerName: "Owner " + id, fwVersion: "2.0.0" }, true);
        }
    }
    function advance(ms) {
        now += ms;
        for (const [fn, at] of timers) if (at <= now) { timers.delete(fn); fn(); }
    }
    return { run, deliver, join, advance, packets, subtitle, dialog, prefix, topic, filters, client, readers };
}

function migratedPhone() {
    const p = phone();
    for (const id of "AB") p.deliver(p.topic(id, "status"), "ONLINE:pcb:2.0.0:u", true);
    p.run("const alerts=[]; globalThis.confirm=()=>true; globalThis.alert=msg=>alerts.push(msg)");
    return p;
}

test("deleting an upgraded second lamp clears its old will before resubscribing", () => {
    const p = migratedPhone();
    const scoped = p.topic("A2", "status"), legacy = "linkedlamp/A2/status";
    p.deliver(scoped, "OFFLINE:2.0.0:u", true);
    p.advance(1600);
    p.run('window.promptRemoveLamp("secondary","Lamp")');
    assert.deepEqual(p.packets.map(packet => packet.topic), [legacy, scoped]);
    assert.ok(p.packets.every(packet => packet.retain && !packet.payload));
    for (const packet of p.packets) p.deliver(packet.topic, packet.payload);
    assert.ok(p.filters.has(legacy));
    assert.equal(p.run("state.hasMySupLamp"), false);
    p.deliver(legacy, "ONLINE:pcb");
    assert.equal(p.run("needsUpgrade(state)"), true);
    const fresh = phone();
    fresh.join(["A","B","A2"]);
    fresh.run('globalThis.confirm=()=>true;window.promptRemoveLamp("secondary","Lamp")');
    assert.equal(fresh.packets.length, 1);
});

test("mixed firmware OTA selects only online outdated generations and deduplicates topics", () => {
    const p = migratedPhone();
    p.deliver("linkedlamp/A2/status", "OFFLINE", true);
    p.run('triggerUpdate("2.0.0")');
    assert.equal(p.packets.length, 0);
    assert.match(p.run("alerts[0]"), /online/);
    p.run('triggerUpdate("2.0.1")');
    assert.deepEqual(p.packets.map(packet => packet.topic), [p.topic("A", "color_trigger")]);
    p.deliver("linkedlamp/A2/status", "ONLINE:neopixel");
    p.run('triggerUpdate("2.0.0")');
    assert.equal(p.packets.at(-1).topic, "linkedlamp/A/color_trigger");
    p.run('triggerUpdate("2.0.1")');
    assert.equal(p.packets.length, 4);
    p.join(["A2"]);
    p.run('triggerUpdate("2.0.1")');
    assert.equal(p.packets.length, 5);
    assert.ok(p.packets.every(packet => !packet.retain && packet.payload.startsWith("OTA:https://")));
});

test("a legacy-only disconnect preserves the old dashboard and prevents an unreachable upgrade", () => {
    const p = phone();
    p.run("state.presetSync.probing=true");
    p.client.handlers.close();
    p.filters.clear();
    p.client.handlers.connect();
    assert.ok([...p.filters].every(topic => topic.startsWith("linkedlamp/")));
    p.deliver("linkedlamp/A/status", "ONLINE:pcb", true);
    p.deliver("linkedlamp/B/status", "ONLINE:pcb", true);
    p.advance(3100);
    assert.ok([...p.filters].every(topic => topic.startsWith("linkedlamp/")));
    p.run('globalThis.alert=()=>{};triggerUpdate("2.0.0");sendSignal("#123456")');
    assert.deepEqual(p.packets.map(packet => packet.topic), ["linkedlamp/B/color_trigger"]);
});

test("an interrupted initial subscription does not strand a new pair in legacy mode", () => {
    const p = phone();
    p.run("state.presetSync.probing=true");
    p.client.handlers.close();
    p.filters.clear();
    p.client.handlers.connect();
    p.advance(3100);
    assert.ok(p.filters.has("demo/linkedlamp/+/+"));
    p.join(["A", "B"]);
    p.run('sendSignal("#778899")');
    assert.equal(p.packets.at(-1).topic, p.prefix + "colors");
});

test("first modern status during old preset reads retries feed discovery after migration", () => {
    const p = phone("A", "_");
    p.deliver(p.topic("A", "presets"), [{ id: "p_a", name: "Hi", color: "#aa1122", shared: true }], true);
    p.advance(550);
    assert.ok(p.run("state.presetSync.reading"));
    p.join(["A","B"]);
    assert.equal(p.filters.has("demo/f/+"), false);
    p.advance(1600);
    p.advance(1600);
    assert.deepEqual([...p.filters], ["demo/f/+"]);
    const early = phone("E", "_");
    early.deliver(early.topic("E", "settings"), { fwVersion: "2.0.0" });
    assert.deepEqual([...early.filters], ["demo/f/+"]);
});

test("individual feed readers cover ten lamps, personal history, delivery, and cleanup", () => {
    for (const me of owners) {
        const p = phone(me, "_", true);
        p.join([me]);
        function deliver(topic, message, retain = false) {
            if (p.filters.has(topic)) return p.deliver(topic, message, retain);
            const reader = p.readers.find(r => r.filters.has(topic));
            assert.ok(reader, topic);
            reader.handlers.message(topic, message, { retain });
        }
        for (const id of keys) deliver(p.topic(id, "status"), "ONLINE:pcb:2.0.0", true);
        for (const id of owners) for (const suffix of ["settings", "presets"]) {
            assert.ok(p.filters.has(p.topic(id, suffix)) || p.readers.some(r => r.filters.has(p.topic(id, suffix))));
        }
        assert.ok(p.readers.length <= 3);
        assert.equal(p.run("groupLamps(state).length"), 10);
        const sender = me === "A" ? "B" : "A";
        deliver(p.topic(me + "2", "time"), sender + ":12345678:" + owners.map(id => id === sender ? 1800000000 : 0).join(":"), true);
        assert.equal(p.run("state.history." + sender), 1800000000);
        p.run('sendSignal("#ee2211")');
        for (const id of keys.filter(id => id[0] !== me)) deliver(p.topic(id, "time"), me + ":00000010:0:0:0:0:0");
        assert.equal(p.subtitle.innerText, "Delivered to all");
        p.client.handlers.close();
        assert.ok(p.readers.every(r => !r.connected));
    }
});

test("a migrated pair imports shared revisions even with no personal list", () => {
    const p = migratedPhone();
    const signal = { id: "p_b", name: "B", color: "#112233", shared: true };
    const shared = [{ id: "p_b", signal, by: "B", revision: 1 }];
    p.deliver("linkedlamp/B/presets", { version: 2, list: [], shared }, true);
    p.advance(1600);
    assert.equal(p.packets.length, 1);
    assert.equal(p.packets[0].topic, p.topic("A", "presets"));
    assert.deepEqual(JSON.parse(p.packets[0].payload).shared, shared);
    p.deliver(p.packets[0].topic, p.packets[0].payload);
    p.advance(1600);
    assert.ok(!p.filters.has("linkedlamp/B/presets"));
});

test("a legacy receipt identifies a sole 1.x secondary without consuming the primary's token", () => {
    const p = phone();
    p.deliver("linkedlamp/B2/status", "ONLINE:pcb", true);
    p.deliver(p.topic("A", "status"), "ONLINE:pcb:2.0.0:m", true);
    p.join(["B", "C"]);
    p.run('sendSignal("#112233")');
    p.deliver("linkedlamp/B/settings", { fwVersion: "1.0.8", lastTapTimestamp: 1800000000 });
    assert.equal(p.run("[...state.receipt.waiting].join()"), "B,C");
    for (const id of "BC") p.deliver(p.topic(id, "time"), "A:00000010:1800000000:0:0:0:0");
    assert.equal(p.subtitle.innerText, "Delivered to all");
});

test("partial status replay keeps the group title and still allows a permanent return to a pair", () => {
    const p = phone();
    p.run('saveAccounts([{uid,active:true,name:"Partner"}])');
    p.join(["A","B","C"]);
    p.client.handlers.close();
    p.filters.clear();
    p.client.handlers.connect();
    p.join(["A"]);
    assert.equal(p.run("loadAccounts()[0].name"), "Owner B & Owner C");
    p.join(["B"]);
    p.advance(1900);
    assert.equal(p.run("loadAccounts()[0].name"), "Owner B");
});

for (const delimiter of ["/", "_"]) {
    test("all ten lamp positions, overlapping sends and per-device delivery " + delimiter, () => {
        for (const sender of owners) {
            const p = phone(sender, delimiter);
            p.join(keys);
            assert.equal(p.run("groupLamps(state).length"), 10);
            p.run('sendSignal("#123456"); sendSignal("#abcdef")');
            assert.equal(p.packets.length, 2);
            assert.deepEqual(p.packets[1], { topic: p.prefix + "colors", payload: sender + ":00000011:#abcdef", retain: false, qos: 0 });
            const others = keys.filter(key => key[0] !== sender);
            const report = sender + ":00000011:" + owners.map(id => id === sender ? 1800000000 : 0).join(":");
            const ack = (key, msg, retained) => p.deliver(p.topic(key, "time"), msg, retained);
            ack(others[0], report, true);
            ack(others[0], report.replace("00000011", "00000010"));
            ack(others[0], report.replace(sender, others[4][0]));
            ack(sender + "2", report);
            ack(others[0], report + ":0");
            assert.equal(p.subtitle.innerText, "Sending...");
            for (const id of others.slice(0, -1)) {
                ack(id, report);
                ack(id, report);
                assert.equal(p.subtitle.innerText, "Signal delivered");
            }
            p.advance(4500);
            assert.equal(p.subtitle.innerText, "Signal delivered");
            ack(others.at(-1), report);
            assert.equal(p.subtitle.innerText, "Delivered to all");
            assert.equal(p.run("state.receipt"), null);
        }
    });

    test("time replay merges both lamps, settings and controls stay local " + delimiter, () => {
        const p = phone("E", delimiter);
        p.join(keys);
        p.deliver(p.topic("E2", "time"), "C:decafbad:0:0:1800000001:0:0", true);
        p.deliver(p.topic("E", "time"), "B:deadbeef:0:1800000000:0:0:0", true);
        p.deliver(p.topic("E", "time"), "C:decafbad:0:0:1700000000:0:0", true);
        p.deliver("stranger/linkedlamp/E/time", "B:decafbad:0:1900000000:0:0:0");
        p.deliver(p.topic("E", "settings"), { fwVersion: "2.0.0", dayBright: 13 });
        assert.equal(p.run("mySettings.lastTapTimestamp"), 1800000001);
        assert.deepEqual(JSON.parse(p.run("JSON.stringify(state.history)")), { C: 1800000001, B: 1800000000 });
        p.run('publishSettings(); turnOffMyLamps(); toggleLampTouch("secondary");');
        assert.equal(p.packets[0].topic, p.topic("E", "settings"));
        assert.equal("lastTapTimestamp" in JSON.parse(p.packets[0].payload), false);
        assert.deepEqual(p.packets.slice(1).map(x => [x.topic, x.payload]), [
            [p.topic("E", "color_trigger"), "OFF:E"], [p.topic("E", "color_trigger"), "TOUCH:E2"]
        ]);
        assert.equal(p.run('lampTopic(state, "E", "calibration")'), p.topic("E", "calibration"));
        assert.equal(p.run("sessionTopic(state)"), p.prefix + "connections");
    });
}

test("a missing secondary prevents an all-delivered result and late replies expire", () => {
    const p = phone();
    p.join(["A", "B", "C", "C2"]);
    p.deliver(p.topic("C2", "status"), "OFFLINE:2.0.0");
    p.run("handleGroupTileTap(uid)");
    const report = "A:00000010:1800000000:0:0:0:0";
    for (const id of ["B", "C"]) p.deliver(p.topic(id, "time"), report);
    assert.equal(p.subtitle.innerText, "Signal delivered");
    p.advance(5100);
    p.deliver(p.topic("C2", "time"), report);
    assert.equal(p.run("state.receipt"), null);
    assert.notEqual(p.subtitle.innerText, "Delivered to all");
    p.run('handleGroupPresetTap(uid, {type:"cycle",colors:[{hex:"#112233", hold:1, trans:2},{hex:"#ffffff",hold:600,trans:0}]})');
    assert.equal(p.packets.at(-1).payload, "A:00000011:CC:112233,1,2;ffffff,600,0");
});

test("old pair, mixed migration, and native pair keep their controls and receipt wording", () => {
    const p = phone("A");
    p.deliver("linkedlamp/A/status", "ONLINE:pcb", true);
    p.deliver("linkedlamp/B/status", "ONLINE:pcb", true);
    p.deliver("linkedlamp/A/settings", { fwVersion: "1.0.8", lastTapTimestamp: 1700000000 }, true);
    p.advance(1200);
    assert.equal(p.dialog.open, true);
    p.run('sendSignal("#ee1234")');
    assert.equal(p.packets.at(-1).topic, "linkedlamp/B/color_trigger");
    p.deliver("linkedlamp/B/settings", { lastTapTimestamp: 1700000001 }, true);
    assert.equal(p.subtitle.innerText, "Sending...");
    p.deliver("linkedlamp/B/settings", { lastTapTimestamp: 1700000002 });
    assert.equal(p.subtitle.innerText, "Signal delivered");
    p.deliver(p.topic("A", "status"), "ONLINE:pcb:2.0.0:m");
    assert.equal(p.dialog.open, false);
    p.run('turnOffMyLamps();sendSignal("#112233")');
    assert.equal(p.packets.at(-3).topic, p.topic("A", "color_trigger"));
    assert.equal(p.packets.at(-2).topic, p.prefix + "colors");
    assert.equal(p.packets.at(-1).topic, "linkedlamp/B/color_trigger");
    assert.equal(p.run("sessionTopic(state)"), "linkedlamp/connections");
    p.join(["A", "B"]);
    p.deliver("linkedlamp/A/status", "OFFLINE", true);
    p.deliver("linkedlamp/A2/status", "ONLINE:pcb", true);
    assert.equal(p.run("state.myLampOnline && state.hasMySupLamp && needsUpgrade(state)"), true);
    assert.equal(p.run("sessionTopic(state)"), "demo/linkedlamp/connections");
    p.join(["A2"]);
    p.deliver("linkedlamp/A2/status", "OFFLINE", true);
    assert.equal(p.run("state.mySupLampOnline && !needsUpgrade(state)"), true);
    p.run('sendSignal("#ff00ff")');
    p.deliver(p.topic("B", "time"), "A:00000012:1800000000:0:0:0:0");
    assert.equal(p.subtitle.innerText, "Signal delivered");
});

test("group sessions check every primary and nighttime but allow an offline secondary", () => {
    const p = phone("C");
    p.join(keys);
    p.deliver(p.topic("D2", "status"), "OFFLINE:2.0.0");
    assert.equal(p.run("connectionProblem(state)"), "");
    p.deliver(p.topic("E", "status"), "OFFLINE:2.0.0");
    assert.match(p.run("connectionProblem(state)"), /Owner E.*offline/);
    p.join(["E"]);
    p.run('isLampInNightMode = settings => settings?.ownerName === "Owner D"');
    assert.match(p.run("connectionProblem(state)"), /Owner D.*Night Mode/);
});

test("a cleared status retires a lamp even when its settings are retained", () => {
    const p = phone();
    p.join(["A", "B", "C", "C2"]);
    p.deliver(p.topic("C2", "status"), "");
    assert.equal(p.run("groupLamps(state).length"), 3);
    p.deliver(p.topic("C", "status"), "");
    assert.equal(p.run("isGroup(state)"), false);
    assert.equal(p.run("connectionProblem(state)"), "");
});

test("out-of-order session replay waits for discovery and applies only once", () => {
    const p = phone();
    p.run("const applied = []; applyConnection = (_, value) => applied.push(value)");
    p.deliver(p.prefix + "connections", "BONFIRE:1800000000000", true);
    assert.equal(p.run("applied.length"), 0);
    p.join(["A", "B", "C"]);
    p.deliver("linkedlamp/connections", "OFF", true);
    assert.equal(p.run("applied.join()"), "BONFIRE:1800000000000");
});

test("a migrated pair releases old subscriptions except its missing second lamp's status", () => {
    const p = phone();
    const snapshot = { version: 2, list: [{ id: "custom", name: "Hello", color: "#123456" }], shared: [] };
    for (const id of ["A", "B"]) p.deliver(p.topic(id, "status"), "ONLINE:pcb:2.0.0:u", true);
    p.deliver("linkedlamp/A/presets", snapshot, true);
    p.advance(1600);
    assert.equal(p.packets.length, 1);
    assert.equal(p.packets[0].topic, p.topic("A", "presets"));
    assert.deepEqual(JSON.parse(p.packets[0].payload), snapshot);
    p.deliver(p.topic("A", "presets"), snapshot);
    p.advance(1600);
    assert.deepEqual([...p.filters].sort(), ["demo/linkedlamp/+/+", "demo/linkedlamp/connections", "linkedlamp/A2/status"]);
    p.client.handlers.close();
    p.filters.clear();
    p.client.handlers.connect();
    p.deliver(p.topic("A", "status"), "ONLINE:pcb:2.0.0:u", true);
    assert.ok(p.filters.has("linkedlamp/A2/status"));
    p.deliver("linkedlamp/A2/status", "ONLINE:pcb");
    p.advance(1300);
    assert.equal(p.dialog.open, true);
    p.join(["A2"]);
    assert.equal(p.dialog.open, false);
    assert.equal(p.filters.size, 2);
    assert.equal(p.packets.length, 1);
});

test("v2 presets merge five authors and ignore obsolete retained lists after migration", () => {
    const p = phone("B");
    p.join(keys);
    for (const by of owners) {
        const id = "p_" + by;
        const signal = { id, color: "#123456", name: by, shared: true };
        p.deliver(p.topic(by, "presets"), { version: 2, list: [], shared: [{ by, id, signal, revision: 1 }] }, true);
    }
    p.deliver("linkedlamp/B/presets", [{ id: "stale", color: "#ff00ff" }], true);
    assert.equal(p.run("state.presets.map(item => item.name).sort().join('')"), "ABCDE");
    p.run("publishPresets(state, state.presets)");
    assert.equal(p.packets.at(-1).topic, p.topic("B", "presets"));
    assert.equal(p.run('decodeUID(encodeUID("test","user","pwd","F","/"))'), null);
});


test("a stale old OFF cannot cancel the scoped session when statuses replay out of order", () => {
    const p = phone();
    p.run("const applied = []; applyConnection = (_, value) => applied.push(value)");
    const fire = "BONFIRE:1800000000000";
    p.deliver(p.prefix + "connections", fire, true);
    p.deliver(p.topic("A", "status"), "ONLINE:pcb:2.0.0:u", true);
    p.deliver("linkedlamp/B/status", "OFFLINE", true);
    p.deliver("linkedlamp/connections", "OFF", true);
    p.deliver(p.topic("B", "status"), "ONLINE:pcb:2.0.0:u", true);
    assert.equal(p.run("applied.at(-1)"), fire);
    p.deliver(p.prefix + "connections", "OFF");
    p.join(["A", "B", "C"]);
    assert.equal(p.run("applied.at(-1)"), "OFF");
});

test("an offline legacy secondary cannot move three people onto different session topics", () => {
    const p = phone();
    p.deliver("linkedlamp/A2/status", "OFFLINE", true);
    for (const id of "AB") p.deliver(p.topic(id, "status"), "ONLINE:pcb:2.0.0:m", true);
    p.join(["C"]);
    assert.equal(p.run("sessionTopic(state)"), p.prefix + "connections");
    assert.equal(p.run("connectionProblem(state)"), "");
    assert.equal(p.run("needsUpgrade(state)"), true);
});

test("pre-clock legacy values are ignored without discarding valid history or delivery tokens", () => {
    const p = phone();
    p.deliver("linkedlamp/A/settings", { lastTapTimestamp: 15, fwVersion: "1.0.8" }, true);
    assert.equal(p.run("mySettings.lastTapTimestamp"), 0);
    p.join(["A", "B", "C"]);
    p.deliver(p.topic("A", "time"), "C:deadbeef:0:15:1800000000:0:0", true);
    assert.deepEqual(JSON.parse(p.run("JSON.stringify(state.history)")), { C: 1800000000 });
    p.run('sendSignal("#ff0000")');
    p.deliver(p.topic("C", "time"), "A:00000010:1800000000:15:0:0:0");
    assert.equal(p.subtitle.innerText, "Signal delivered");
});

test("denied underscore wildcard retries individual feeds after a cached modern reconnect", () => {
    const p = phone("A", "_", true);
    p.join(["B"]);
    p.deliver(p.topic("A", "status"), "ONLINE:pcb");
    p.deliver(p.topic("A", "settings"), { lastTapTimestamp: 1800000000, fwVersion: "1.0.8" });
    p.run("publishSettings()");
    const doc = JSON.parse(p.packets.at(-1).payload);
    assert.equal(doc.lastTapTimestamp, 1800000000);
    assert.equal(doc.fwVersion, "1.0.8");
    p.filters.clear();
    p.client.handlers.connect();
    assert.equal(p.filters.size, 9);
    assert.ok(p.filters.has("demo/f/ll_A_settings") && p.filters.has("demo/f/ll_B_status"));
    assert.ok(p.filters.has("demo/f/ll_connections") && p.filters.has("demo/f/ll_A_presets"));
});

test("group names and recipients remain distinct across status changes and cached replay", () => {
    const p = phone();
    p.run('saveAccounts([{uid,name:"Lamps · Lamp B, Lamp C",active:true}]); state.partnerName = "Lamps · Lamp B, Lamp C";');
    for (const id of "ABC") p.deliver(p.topic(id, "status"), "ONLINE:pcb:2.0.0", true);
    assert.equal(p.run("state.partnerName"), "everyone");
    assert.equal(p.run("partnerName"), "everyone");
    assert.equal(p.run("accountPartner(loadAccounts()[0])"), "everyone");
    assert.equal(p.run("accountTitle(loadAccounts()[0])"), "Lamp B & Lamp C");
    p.join(["B", "C", "D"]);
    assert.equal(p.run("accountTitle(loadAccounts()[0])"), "Owner B, Owner C & Owner D");
    assert.equal(p.run('localStorage.getItem("ll_name")'), "everyone");
    for (const id of "CD") p.deliver(p.topic(id, "status"), "");
    assert.equal(p.run("signalLabel()"), "Tap to signal Owner B");
    assert.equal(p.run('accountTitle(loadAccounts()[0], "Lamp")'), "Owner B's Lamp");
});

test("a newer primary does not mask an outdated second lamp or another owner's versions", () => {
    const p = phone("B");
    p.join(["A", "B", "B2"]);
    p.deliver(p.topic("B", "status"), "ONLINE:pcb:2.0.1");
    assert.equal(p.run('outdatedLamps(state, "2.0.1").map(([id]) => id).join()'), "B2");
    p.deliver(p.topic("B2", "status"), "ONLINE:pcb:2.0.1");
    assert.equal(p.run('outdatedLamps(state, "2.0.1").length'), 0);
});

test("custom names are private per account and clearing restores the latest member names", () => {
    const p = phone("A");
    p.run('saveAccounts([{uid,active:true,name:"Partner"},{uid:"pair",name:"Sam"},{uid:"other",name:"Ben & Leo",multi:true}])');
    p.join(["A","B","C"]);
    assert.equal(p.subtitle.innerText, "Tap to signal everyone");
    p.run('renameGroup(uid, "  Family & friends  "); renameGroup("other", "Office")');
    assert.equal(p.run("state.displayName"), "Family & friends");
    assert.equal(p.run("accountTitle(loadAccounts()[0])"), "Family & friends");
    assert.equal(p.run("accountTitle(loadAccounts()[1])"), "Sam's Group");
    assert.equal(p.run("accountTitle(loadAccounts()[2])"), "Office");
    assert.equal(p.subtitle.innerText, "Tap to signal Family & friends");
    assert.equal(p.run("state.partnerName"), "everyone");
    p.deliver(p.topic("C", "settings"), { ownerName: "Claire", fwVersion: "2.0.0" });
    assert.equal(p.run("state.displayName"), "Family & friends");
    assert.equal(p.subtitle.innerText, "Tap to signal Family & friends");
    p.run('renameGroup(uid, "  ")');
    assert.equal(p.subtitle.innerText, "Tap to signal everyone");
    assert.equal(p.run("state.displayName"), "Owner B & Claire");
    assert.equal(p.run("loadAccounts()[0].customName"), undefined);
    assert.equal(p.run("accountTitle(loadAccounts()[2])"), "Office");
    assert.equal(p.packets.length, 0);
});

test("a group rename waits for receipts and follows the number of people across reconnects", () => {
    const p = phone();
    p.run('saveAccounts([{uid, active:true, name:"Partner"}])');
    p.join(["A", "A2", "B", "B2", "C"]);
    p.run('startReadReceiptTracking(); renameGroup(uid, "Family")');
    assert.equal(p.subtitle.innerText, "Sending...");
    p.run('confirmReadReceipt("Delivered to all"); renameGroup(uid, "Home")');
    assert.equal(p.subtitle.innerText, "Delivered to all");
    p.advance(4000);
    assert.equal(p.subtitle.innerText, "Tap to signal Home");
    p.client.handlers.connect();
    p.join(["A", "A2", "B", "B2"]);
    assert.equal(p.run("signalLabel()"), "Tap to signal Home");
    p.advance(1800);
    assert.equal(p.subtitle.innerText, "Tap to signal Owner B");
    p.join(["C"]);
    assert.equal(p.subtitle.innerText, "Tap to signal Home");
});

test("pairs keep their default titles and can be renamed without changing the recipient", () => {
    const p = phone();
    p.run('saveAccounts([{uid, active:true, name:"Partner"}])');
    p.join(["A", "A2", "B", "B2"]);
    assert.equal(p.run('accountTitle(loadAccounts()[0], "Lamp")'), "Owner B's Lamp");
    assert.equal(p.run('accountTitle(loadAccounts()[0])'), "Owner B's Group");
    p.run('renameGroup(uid, "  Long distance  ")');
    assert.equal(p.run('accountTitle(loadAccounts()[0], "Lamp")'), "Long distance");
    assert.equal(p.run("state.displayName"), "Long distance");
    assert.equal(p.run("accountPartner(loadAccounts()[0])"), "Owner B");
    assert.equal(p.run("signalLabel()"), "Tap to signal Owner B");
    p.deliver(p.topic("B", "settings"), { ownerName: "Pat", fwVersion: "2.0.0" });
    assert.equal(p.run('defaultAccountTitle(loadAccounts()[0], "Lamp")'), "Pat's Lamp");
    assert.equal(p.run('accountTitle(loadAccounts()[0])'), "Long distance");
    assert.equal(p.run("signalLabel()"), "Tap to signal Pat");
    p.run('renameGroup(uid, "  ")');
    assert.equal(p.run('accountTitle(loadAccounts()[0], "Lamp")'), "Pat's Lamp");
    assert.equal(p.run("state.displayName"), "Pat's Group");
    assert.equal(p.run("loadAccounts()[0].customName"), undefined);
    assert.equal(p.packets.length, 0);
});
