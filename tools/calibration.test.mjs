// node --test tools/calibration.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { tests, fitProfile, hex, paletteColors, shade } from "../docs/my/color-profile.js";
import { CalibrationLink } from "../docs/my/calibration-link.js";

const rgbHex = rgb => hex(rgb);
const values = data => data.match(/....../g).map(rgb => rgb.match(/../g).map(c => parseInt(c,16) / 255));
const normalize = rgb => rgb.map(c => c / Math.max(...rgb));
const sorted = tests.slice(0,16).sort((a,b) => a.index - b.index);
const expected = sorted.map(t => hex(t.rgb)).join("");

test("all 16 mixed nodes at both brightnesses with a direct match in the picker", () => {
    assert.equal(tests.length, 32);
    for (const level of [90,255]) {
        const plane = tests.filter(t => t.peak === level);
        assert.equal(new Set(plane.map(t => t.index)).size, 16);
        for (const sample of plane) {
            assert.ok(sample.rgb.filter(Boolean).length >= 2);
            assert.equal(sample.value, hex(sample.rgb, level));
            const swatches = paletteColors(sample.rgb, "near").map(rgbHex);
            assert.equal(swatches.length, 49);
            assert.equal(new Set(swatches).size, 49);
            assert.equal(swatches[24], hex(sample.rgb));
        }
    }
    assert.equal(fitProfile(tests.map(t => t.rgb)), expected.repeat(2));
    assert.throws(() => fitProfile([]));
});

test("white sits at the center of progressively stronger directional tints", () => {
    const white = [1,1,1];
    const near = paletteColors(white, "near"), fine = paletteColors(white, "fine");
    for (const grid of [near, fine]) {
        assert.deepEqual(grid[24], white);
        assert.equal(new Set(grid.map(rgbHex)).size, 49);
        assert.ok(grid[21][0] > grid[21][2] && grid[27][2] > grid[27][0]);
        assert.ok(grid[3][1] > grid[3][0] && grid[45][1] < grid[45][0]);
        for (const direction of [-8,-7,-6,-1,1,6,7,8]) {
            for (let i = 1; i <= 3; i++)
                assert.ok(Math.min(...grid[24+i*direction]) < Math.min(...grid[24+(i-1)*direction]));
        }
    }
    assert.ok(Math.min(...fine[0]) > Math.min(...near[0]));
});

test("fine-tuning centers each nearby choice, including pale tints", () => {
    for (const {rgb} of sorted) {
        for (const choice of paletteColors(rgb, "near")) {
            const fine = paletteColors(choice, "fine").map(rgbHex);
            assert.equal(new Set(fine).size, 49, hex(choice));
            assert.equal(fine[24], hex(choice));
        }
    }
});

test("orange includes red, pink and orange, and the whole hue wheel is reachable", () => {
    const orange = shade(30,1);
    const near = paletteColors(orange,"near").map(rgbHex);
    for (const color of ["ff0000","ff8000","ff0080","ff80bf","ffff00"]) assert.ok(near.includes(color), color);
    const wide = paletteColors(orange,"wide").map(rgbHex);
    assert.equal(new Set(wide).size,49);
    assert.equal(wide[24],"ffffff");
    assert.deepEqual(wide.filter(c => c !== "ffffff").filter((_,i) => i%8 === 0),
        ["ff0000","ffff00","00ff00","00ffff","0000ff","ff00ff"]);
});

test("inverse correction reduces simulated channel imbalance and keeps the two levels independent", () => {
    function lamp(rgb) { return normalize(rgb.map((v,c) => v * [1,.55,.75][c])); }
    const profile = fitProfile(tests.map(t => t.peak === 90 ? lamp(t.rgb) : t.rgb));
    assert.equal(profile.length,192);
    assert.equal(profile.slice(96),expected);
    const correction = values(profile.slice(0,96));
    let before = 0, after = 0;
    for (const [i,{rgb}] of sorted.entries()) {
        const error = output => lamp(output).reduce((sum,c,j) => sum + (c-rgb[j])**2,0);
        before += error(rgb);
        after += error(correction[i]);
        assert.equal(Math.max(...correction[i]),1);
    }
    assert.ok(after < before * .15, JSON.stringify({ before, after }));
    // Orange looks redder than requested, so the lamp should add green.
    assert.ok(correction[sorted.findIndex(t => t.index === 21)][1] > .65);
});

test("overlapping measurements still yield a finite bounded profile", () => {
    for (const rgb of [[1,0,0], [1,1,1], [0,.5,1]]) {
        const profile = fitProfile(tests.map(() => rgb));
        assert.match(profile, /^[a-f0-9]{192}$/);
        for (const color of values(profile)) assert.equal(Math.max(...color),1);
    }
});

class Broker extends EventEmitter {
    connected = true;
    requests = [];
    subscribe(topic, opts, done) { this.topic = topic; done(null,[{qos:0}]); }
    publish(topic, message, options, done) {
        assert.equal(topic,this.topic);
        assert.deepEqual(options, {qos:0,retain:false});
        this.requests.push(message);
        done?.();
    }
    unsubscribe(topic) { assert.equal(topic, this.topic); this.topic = null; }
    reply(status, packet) {
        this.emit("message",this.topic,"!" + this.requests.at(-1).slice(1,10) + status,packet);
    }
}

for (const [topic, target] of [["linkedlamp/A/calibration",1],["example/f/ll_B_calibration",2]]) {
    test("only matching transient replies can advance " + topic, async () => {
        const broker = new Broker();
        const link = new CalibrationLink(broker,topic,target);
        const result = link.send("T","ff8000");
        const [request] = broker.requests;
        assert.equal(request.length,16);
        assert.equal(request.slice(0,2),"T"+target);
        broker.emit("message",topic,request);
        broker.emit("message",topic,"!"+(3-target)+request.slice(2,10)+"0");
        broker.emit("message","other","!"+request.slice(1,10)+"0");
        broker.reply("0",{retain:true});
        await assert.rejects(link.send("D"),/Waiting/);
        broker.reply("1");
        assert.equal(await result,true);
        const trial = link.send("P","ffffff"+expected.repeat(2));
        assert.equal(broker.requests.at(-1).length,208);
        broker.reply("1");
        await trial;
        link.close();
        assert.equal(broker.requests.map(s => s[0]).join(""),"TPX");
        assert.equal(broker.listenerCount("message"),0);
        assert.equal(broker.listenerCount("close"),0);
        assert.equal(broker.topic,null);
    });
}

test("disconnect, expired preview and concurrent calibration are recoverable without queued commands", async () => {
    const broker = new Broker();
    const link = new CalibrationLink(broker,"linkedlamp/B/calibration",1);
    const result = link.send("T","ffffff");
    broker.connected = false;
    broker.emit("close");
    await assert.rejects(result,/Connection lost/);
    await assert.rejects(link.send("S"),/connection/);
    assert.equal(broker.requests.length,1);
    broker.connected = true;
    const trial = link.send("V","ffffff");
    broker.reply("L");
    await assert.rejects(trial,/expired/);
    const again = link.send("T","ffffff");
    broker.reply("B");
    await assert.rejects(again,/busy/);
    link.close();
});
