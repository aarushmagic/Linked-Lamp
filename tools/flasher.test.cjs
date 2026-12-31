// Run with node --test tools/flasher.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");

const file = name => path.join(__dirname, "../docs/flash", name);
const source = name => fs.readFileSync(file(name), "utf8");
const context = vm.createContext({ window: {}, TextEncoder, btoa, setTimeout, clearTimeout });
vm.runInContext(source("version.js"), context);
vm.runInContext(source("flasher.js"), context);
const group = vm.runInContext(source("group.js") + "\nLampGroup", context);
const connection = {
    mqttServer: "lamp.example", mqttPort: 8883, wsServer: "phone.example:443",
    mqttUser: "team", mqttPass: "tëst+空", delimiter: "/"
};
const letters = people => people.map(p => p.id).join("");
const pending = people => letters(group.queue(people));
const scoped = "team/linkedlamp/";

test("new groups start with A and B, fill gaps and stop at five people", () => {
    const people = group.roster([]);
    assert.equal(pending(people), "AB");
    for (const id of "CDE") assert.equal(group.addPerson(people), id);
    assert.equal(group.addPerson(people), undefined);
    assert.equal(pending(people), "ABCDE");
    people.splice(2, 1);
    assert.equal(group.addPerson(people), "C");
    assert.equal(letters(people), "ABCDE");
});

test("only new or explicitly selected people enter the queue, even after a rescan", () => {
    const scan = group.inventory(connection);
    scan.receive(scoped + "A/status", "OFFLINE:2.0.0");
    scan.receive(scoped + "A2/status", "ONLINE:pcb:2.0.0");
    scan.receive(scoped + "B/settings", '{"ownerName":"Alex","hwType":"neopixel"}');
    const people = group.roster(scan.people());
    assert.equal(people[0].second, true);
    assert.equal(people[1].name, "Alex");
    assert.equal(people[1].hwType, "neopixel");
    assert.equal(pending(people), "");
    group.addPerson(people);
    assert.equal(pending(people), "C");
    people[1].selected = true;
    assert.equal(pending(people), "BC");
    people[2].kind = "done";
    const refreshed = group.roster(scan.people(), people);
    assert.equal(pending(refreshed), "");
    assert.equal(group.addPerson(refreshed), "D");
    assert.equal(pending(refreshed), "D");
});

test("manual reservations work before first Wi-Fi setup, and a newly discovered ID supersedes a draft", () => {
    const people = group.roster([]);
    for (const p of people) p.kind = "reserved";
    group.addPerson(people);
    group.addPerson(people);
    assert.equal(pending(people), "CD");
    const scan = group.inventory(connection);
    scan.receive(scoped + "C2/status", "OFFLINE:2.0.0");
    const next = group.roster(scan.people(), people);
    assert.equal(pending(next), "D");
    assert.equal(next[2].kind, "found");
});

test("ten retained physical lamps collapse to five people, including offline lamps", () => {
    const scan = group.inventory(connection);
    for (const id of "ABCDE") {
        scan.receive(scoped + id + "/settings", JSON.stringify({ ownerName: "Person " + id }));
        scan.receive(scoped + id + "/status", "ONLINE:pcb:2.0.0");
        scan.receive(scoped + id + "2/status", "OFFLINE:2.0.0");
    }
    const people = group.roster(scan.people());
    assert.equal(letters(people), "ABCDE");
    assert.equal(pending(people), "");
    assert.ok(people.every(p => p.second && !p.legacy));
    assert.equal(group.addPerson(people), undefined);
});

test("v2 status and names supersede old retained values in either arrival order", () => {
    for (const first of [true, false]) {
        const scan = group.inventory(connection);
        function old() {
            scan.receive("linkedlamp/A/status", "ONLINE:pcb");
            scan.receive("linkedlamp/A/settings", '{"ownerName":"Old"}');
            scan.receive("linkedlamp/B/status", "OFFLINE");
        }
        if (first) old();
        scan.receive(scoped + "A/status", "ONLINE:pcb:2.0.0:u");
        scan.receive(scoped + "A/settings", '{"ownerName":"New"}');
        if (!first) old();
        assert.equal(letters(scan.people()), "AB");
        assert.equal(scan.people()[0].name, "New");
        assert.equal(scan.people()[0].legacy, false);
        assert.equal(scan.people()[1].legacy, true);
        scan.receive("linkedlamp/A2/status", "ONLINE:neopixel");
        assert.equal(scan.people()[0].legacy, true);
        scan.receive(scoped + "A2/status", "OFFLINE:2.0.0:m");
        assert.equal(scan.people()[0].legacy, false);
    }
});

test("underscore feeds detect both versions and ignore unrelated or malformed traffic", () => {
    const scan = group.inventory({ ...connection, delimiter: "_" });
    assert.equal(scan.filters.join(""), "team/f/+");
    scan.receive("team/f/ll_A_status", "ONLINE:pcb");
    scan.receive("team/f/ll_C_settings", '{"ownerName":"Test","fwVersion":"2.0.0"}');
    scan.receive("team/f/ll_C2_status", "OFFLINE:2.0.0");
    scan.receive("other/f/ll_E_status", "ONLINE:pcb:2.0.0");
    scan.receive("team/f/ll_D_settings", "broken");
    scan.receive("team/f/ll_E_status", "unrelated");
    scan.receive("team/f/ll_X_status", "OFFLINE");
    scan.receive("linkedlamp/B/status", "OFFLINE");
    const people = group.roster(scan.people());
    assert.equal(letters(people), "AC");
    assert.equal(people[0].legacy, true);
    assert.equal(people[1].legacy, false);
    assert.equal(group.addPerson(people), "B");
    assert.equal(pending(people), "B");
});

test("a scan reads only status and settings, then disconnects gracefully", async () => {
    const client = new EventEmitter();
    let ended;
    client.connected = true;
    client.end = forced => { ended = forced; client.emit("close"); };
    client.subscribe = (filters, ready) => {
        assert.equal(filters.length, 4);
        assert.ok(filters.every(f => f.endsWith("/+/status") || f.endsWith("/+/settings")));
        ready(null, filters.map(topic => ({ topic, qos: topic.startsWith(scoped) ? 0 : 128 })));
        client.emit("message", scoped + "A/status", Buffer.from("OFFLINE:2.0.0"));
        client.emit("message", scoped + "B/status", Buffer.from("ONLINE:pcb:2.0.0"));
        client.emit("message", scoped + "A/settings", Buffer.from('{"ownerName":"Jay"}'));
    };
    const result = group.discover(connection, {
        connect(url, options) {
            assert.equal(url, "wss://phone.example:443/mqtt");
            assert.equal(options.reconnectPeriod, 0);
            assert.equal(options.clean, true);
            return client;
        }
    });
    client.emit("connect");
    const scan = await result;
    assert.equal(scan.error, "");
    assert.equal(scan.partial, true);
    assert.equal(letters(scan.people), "AB");
    assert.equal(scan.people[0].name, "Jay");
    assert.equal(ended, false);
});

test("a failed broker check preserves partial results and lets the wizard recover", async () => {
    const client = new EventEmitter();
    client.end = () => client.emit("close");
    const result = group.discover(connection, { connect: () => client });
    client.emit("message", scoped + "C/status", "ONLINE:pcb:2.0.0");
    client.emit("error", new Error("connection lost"));
    const scan = await result;
    assert.equal(scan.error, "connection lost");
    assert.equal(letters(scan.people), "C");
    assert.ok((await group.discover(connection, undefined)).error);
});

test("ports, UTF-8 credentials and ID match across dashboard and firmware config for A–E", () => {
    assert.equal(group.endpoint("wss://host.example:443/mqtt", 8084).port, 443);
    assert.equal(group.endpoint("mqtts://host.example:8883", 8883).host, "host.example");
    for (const bad of ["", "bad address", "host:0", "host:65536", "host:80:80", "host/path"]) {
        assert.throws(() => group.endpoint(bad, 8084));
    }
    for (const delimiter of ["/", "_"]) {
        for (const id of "ABCDE") {
            const c = { ...connection, delimiter };
            const uid = group.dashboardId(c, id);
            assert.match(uid, /^[\w-]+$/);
            const data = JSON.parse(Buffer.from(uid, "base64url"));
            const config = JSON.parse(context.window.LinkedLampFlasher.generateConfigJSON(
                id, c.mqttServer, c.mqttPort, c.mqttUser, c.mqttPass, "Nél", delimiter));
            assert.deepEqual(data, { s: "phone.example:443", u: "team", p: c.mqttPass, id,
                ...(delimiter === "_" ? { d: "_" } : {}) });
            assert.deepEqual(config, {
                device_id: id, mqtt_server: "lamp.example", mqtt_port: 8883, mqtt_user: data.u,
                mqtt_pass: data.p, delimeter: delimiter, owner_name: "Nél", ota_url: "https://www.linkedlamp.com"
            });
        }
    }
});

test("USB flashing revalidates downloads even when the version is unchanged", async () => {
    const requests = [];
    const installer = vm.createContext({
        window: {},
        fetch: async (url, options) => {
            requests.push([url, options.cache]);
            return { ok: true, arrayBuffer: async () => Uint8Array.of(requests.length).buffer };
        }
    });
    vm.runInContext(source("flasher.js"), installer);
    const url = "firmware.bin?v=2.0.0";
    assert.equal((await installer.fetchBinary(url))[0], 1);
    assert.equal((await installer.fetchBinary(url))[0], 2);
    assert.deepEqual(requests, [[url, "no-cache"], [url, "no-cache"]]);
});

test("installer release matches both firmware builds and browser manifest", () => {
    const { stable, images } = JSON.parse(source("version.json"));
    assert.equal(context.window.LINKED_LAMP_VERSIONS.stable, stable);
    assert.deepEqual(JSON.parse(JSON.stringify(context.window.LINKED_LAMP_VERSIONS.images)), images);
    const roots = fs.readFileSync(file("../../firmware/ota_roots.bin"));
    for (const [kind, binary] of [["pcb", "firmware.bin"], ["neopixel", "firmware-neo.bin"]]) {
        const image = fs.readFileSync(file(binary));
        assert.equal(image[0], 0xe9);
        assert.ok(image.length < 0x1e0000);
        assert.ok(image.includes(stable));
        assert.ok(image.includes(roots));
        assert.equal(images[kind].size, image.length);
        assert.equal(images[kind].sha256, require("node:crypto").createHash("sha256").update(image).digest("hex"));
        assert.ok(source("../../firmware/" + kind + "/include/version.h").includes('"' + stable + '"'));
    }
});

test("the migration hint is limited to A and B in existing pairs", () => {
    for (const id of "ABCDE") for (const legacy of [false, true]) {
        const config = JSON.parse(context.window.LinkedLampFlasher.generateConfigJSON(
            id, "broker", 8883, "team", "pass", "L", "/", legacy));
        assert.equal(!!config.legacy_pair, legacy && id <= "B");
    }
});

test("restricted feed installation scans exact names in two bounded batches", async () => {
    const client = new EventEmitter();
    const subscribed = new Set();
    client.connected = true;
    client.end = () => client.emit("close");
    client.unsubscribe = topics => topics.forEach(topic => subscribed.delete(topic));
    client.subscribe = (topics, done) => {
        const wildcard = topics.includes("team/f/+");
        if (!wildcard) topics.forEach(topic => subscribed.add(topic));
        assert.ok(subscribed.size <= 10);
        done(null, topics.map(topic => ({ topic, qos: wildcard ? 128 : 1 })));
        if (subscribed.has("team/f/ll_E2_status")) client.emit("message", "team/f/ll_E2_status", "ONLINE:pcb:2.0.0");
        if (subscribed.has("team/f/ll_E_settings")) client.emit("message", "team/f/ll_E_settings", '{"fwVersion":"2.0.0","ownerName":"June"}');
    };
    const scan = group.discover({ ...connection, delimiter: "_" }, { connect: () => client });
    client.emit("connect");
    const result = await scan;
    assert.equal(result.error, "");
    assert.equal(result.partial, false);
    assert.equal(result.people[0].name, "June");
    assert.equal(result.people[0].second, true);
});

test("status-only discovery selects NeoPixel hardware and flags unversioned underscore settings", () => {
    const scan = group.inventory({ ...connection, delimiter: "_" });
    scan.receive("team/f/ll_A_status", "ONLINE:neopixel:2.0.0");
    scan.receive("team/f/ll_B_settings", '{"ownerName":"Sam"}');
    const [a, b] = scan.people();
    assert.equal(a.hwType, "neopixel");
    assert.equal(a.legacy, false);
    assert.equal(b.legacy, true);
});
