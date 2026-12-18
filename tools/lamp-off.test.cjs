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

for (const [delimiter, topic] of [["/", "linkedlamp/connections"], ["_", "example/f/ll_connections"]]) {
    test("one transient off command per side on " + topic, () => {
        const { run, sent, errors } = dashboard();
        run(`mqtt_delimiter = "${delimiter}"; hasMySupLamp = myLampOnline = mySupLampOnline = true`);
        const before = run("JSON.stringify(mySettings)");
        run('myDeviceId = "A"; turnOffMyLamps()');
        // A secondary can receive the same command even when its primary is offline.
        run('myDeviceId = "B"; myLampOnline = false; turnOffMyLamps()');
        assert.deepEqual(sent, [
            { topic, payload: "OFF:A", retain: false, qos: 0 },
            { topic, payload: "OFF:B", retain: false, qos: 0 }
        ]);
        assert.deepEqual(errors, []);
        assert.equal(run("JSON.stringify(mySettings)"), before);
        assert.equal(run("pendingReadReceipt"), false);
        // An echo must never be interpreted as the pair-wide session stop.
        for (const { payload } of sent) assert.equal(run(`parseConnection("${payload}")`), null);
    });
}

test("no queued command when disconnected, offline, or on known older firmware", () => {
    const { run, sent, errors } = dashboard();
    run("client.connected = false; turnOffMyLamps()");
    run("client.connected = true; myLampOnline = mySupLampOnline = false; turnOffMyLamps()");
    run('myLampOnline = true; mySettings.fwVersion = "1.0.6"; turnOffMyLamps()');
    assert.deepEqual(sent, []);
    assert.equal(errors.length, 3);
});
