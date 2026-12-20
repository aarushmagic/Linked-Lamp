// node --test tools/lamp-off.test.cjs
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const script = new vm.Script(fs.readFileSync(path.join(__dirname, "../docs/my/script.js"), "utf8"));

function dashboard() {
    const sent = [], errors = [];
    const client = {
        connected: true,
        publish(topic, payload, options, done) {
            sent.push({ topic, payload, ...options });
            done();
        }
    };
    const context = vm.createContext({ window: { addEventListener() {} }, client, errors });
    script.runInContext(context);
    const run = code => vm.runInContext(code, context);
    run(`
        mqttClient = client;
        mqtt_user = "example";
        mySettings.fwVersion = "1.0.7";
        mySettings.lastTapTimestamp = 123;
        mySettings.ambientMode = true;
        showToast = message => errors.push(message);
        updateLampOffButton = () => {};
    `);
    return { run, sent, errors };
}

for (const [delimiter, topicA, topicB] of [
    ["/", "linkedlamp/A/color_trigger", "linkedlamp/B/color_trigger"],
    ["_", "example/f/ll_A_color_trigger", "example/f/ll_B_color_trigger"]
]) {
    test("one transient off command per side on " + topicA, () => {
        const { run, sent, errors } = dashboard();
        run(`mqtt_delimiter = "${delimiter}"; hasMySupLamp = myLampOnline = mySupLampOnline = true`);
        const before = run("JSON.stringify(mySettings)");
        run('myDeviceId = "A"; turnOffMyLamps()');
        // A secondary can receive the same command even when its primary is offline.
        run('myDeviceId = "B"; myLampOnline = false; turnOffMyLamps()');
        assert.deepEqual(sent, [
            { topic: topicA, payload: "OFF:A", retain: false, qos: 0 },
            { topic: topicB, payload: "OFF:B", retain: false, qos: 0 }
        ]);
        assert.deepEqual(errors, []);
        assert.equal(run("JSON.stringify(mySettings)"), before);
        assert.equal(run("pendingReadReceipt"), false);
    });
}

test("no queued off command when disconnected or offline", () => {
    const { run, sent, errors } = dashboard();
    run("client.connected = false; turnOffMyLamps()");
    run("client.connected = true; myLampOnline = mySupLampOnline = false; turnOffMyLamps()");
    assert.deepEqual(sent, []);
    assert.equal(errors.length, 2);
});

for (const [delimiter, topicA, topicB] of [
    ["/", "linkedlamp/A/color_trigger", "linkedlamp/B/color_trigger"],
    ["_", "example/f/ll_A_color_trigger", "example/f/ll_B_color_trigger"]
]) {
    test("transient touch toggle targets primary and secondary separately on " + topicA, () => {
        const { run, sent, errors } = dashboard();
        run(`mqtt_delimiter = "${delimiter}"; hasMySupLamp = myLampOnline = mySupLampOnline = true`);
        const before = run("JSON.stringify(mySettings)");
        run('myDeviceId = "A"; toggleLampTouch("primary", "My Lamp")');
        run('myDeviceId = "A"; toggleLampTouch("secondary", "My Second Lamp")');
        run('myDeviceId = "B"; toggleLampTouch("primary", "My Lamp")');
        run('myDeviceId = "B"; toggleLampTouch("secondary", "My Second Lamp")');
        assert.deepEqual(sent, [
            { topic: topicA, payload: "TOUCH:A", retain: false, qos: 0 },
            { topic: topicA, payload: "TOUCH:A2", retain: false, qos: 0 },
            { topic: topicB, payload: "TOUCH:B", retain: false, qos: 0 },
            { topic: topicB, payload: "TOUCH:B2", retain: false, qos: 0 }
        ]);
        assert.equal(errors.length, 4);
        assert.equal(run("JSON.stringify(mySettings)"), before);
    });
}

test("touch toggle guards disconnected and offline targets", () => {
    const { run, sent, errors } = dashboard();
    run('myDeviceId = "A"; client.connected = false; toggleLampTouch("primary", "My Lamp")');
    run('client.connected = true; myLampOnline = false; mySupLampOnline = true; toggleLampTouch("primary", "My Lamp")');
    run('myLampOnline = true; mySupLampOnline = false; toggleLampTouch("secondary", "My Second Lamp")');
    assert.deepEqual(sent, []);
    assert.equal(errors.length, 3);
});

test("a stale firmware report does not block power or touch commands", () => {
    const { run, sent } = dashboard();
    run('myDeviceId = "A"; myLampOnline = true; mySettings.fwVersion = "1.0.0"');
    run('turnOffMyLamps(); toggleLampTouch("primary", "My Lamp")');
    assert.deepEqual(sent.map(packet => packet.payload), ["OFF:A", "TOUCH:A"]);
});
