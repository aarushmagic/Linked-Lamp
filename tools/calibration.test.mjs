// node --test tools/calibration.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { tests, fitProfile, hex, colorField, shade } from "../docs/my/color-profile.js";
import { CalibrationLink } from "../docs/my/calibration-link.js";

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
            const center = colorField(sample.rgb)(0, 0);
            assert.deepEqual(center, sample.rgb);
            assert.equal(hex(center, level), sample.value);
        }
    }
    const unchanged = tests.map(t => colorField(t.rgb, { x: 0, y: 0 })(0, 0));
    assert.equal(fitProfile(unchanged), expected.repeat(2));
    assert.throws(() => fitProfile([]));
});

test("white sits at the center of progressively stronger directional tints", () => {
    const white = [1,1,1];
    const near = colorField(white), fine = colorField(white, { x: 0, y: 0 });
    for (const field of [near, fine]) {
        assert.deepEqual(field(0, 0), white);
        assert.ok(field(-1, 0)[0] > field(-1, 0)[2] && field(1, 0)[2] > field(1, 0)[0]);
        assert.ok(field(0, -1)[1] > field(0, -1)[0] && field(0, 1)[1] < field(0, 1)[0]);
        for (const [dx,dy] of [[1,0],[-1,0],[0,1],[0,-1],[1,1],[-1,-1]]) {
            let previous = 1;
            for (let i = 1; i <= 32; i++) {
                const min = Math.min(...field(dx*i/32, dy*i/32));
                assert.ok(min < previous);
                previous = min;
            }
        }
    }
    assert.ok(Math.min(...fine(1, 0)) > Math.min(...near(1, 0)));
    assert.ok(Math.min(...fine(1, 0)) < .9);
});

test("fine-tuning zooms the same surface around any pick, including edges and white", () => {
    for (const {rgb} of sorted) {
        const near = colorField(rgb);
        for (const x of [-1,-.37,0,.51,1]) for (const y of [-1,-.7,0,.32,1]) {
            const fine = colorField(rgb, { x, y });
            assert.deepEqual(fine(0,0), near(x,y));
            for (const u of [-1,0,1]) for (const v of [-1,0,1]) {
                const sample = fine(u,v);
                assert.deepEqual(sample, near(x + .4*u, y + .4*v));
                assert.equal(Math.max(...sample), 1);
                assert.ok(Math.min(...sample) >= 0);
            }
        }
    }
});

test("orange reaches red and pink, and fine-tuning keeps a visible range of hues", () => {
    const orange = shade(30,1);
    const near = colorField(orange);
    assert.equal(hex(near(-1,0)), "ff0080");
    assert.equal(hex(near(-1,1)), "ff80bf");
    assert.equal(hex(near(-.5,0)), "ff0000");
    assert.equal(hex(near(0,0)), "ff8000");
    assert.equal(hex(near(.5,0)), "ffff00");
    const fine = colorField(orange, { x: 0, y: 0 });
    assert.equal(hex(fine(-1,0)), hex(shade(6,1)));
    assert.equal(hex(fine(1,0)), hex(shade(54,1)));
    for (const field of [near, fine]) {
        const colors = new Set();
        for (let i = -160; i <= 160; i++) colors.add(hex(field(i/160,0)));
        assert.ok(colors.size > 190);
    }
});

test("no visible jumps while dragging across a hue boundary or zoomed edge", () => {
    for (const {rgb} of sorted) {
        for (const focus of [null, {x:-1,y:-1}, {x:1,y:1}]) {
            const field = colorField(rgb,focus);
            for (const axis of [0,1]) {
                let previous;
                for (let i = -160; i <= 160; i++) {
                    const color = axis ? field(.07,i/160) : field(i/160,-.07);
                    if (previous) assert.ok(color.every((c,j) => Math.abs(c - previous[j]) < .01));
                    previous = color;
                }
            }
        }
    }
});

test("fine-tuning a pale orange fades to white without crossing into blue", () => {
    for (const saturation of [.5, 1]) {
        const field = colorField(shade(30, saturation), { x: 0, y: -1 });
        assert.equal(hex(field(0,-1)), "ffffff");
        let last = 1;
        for (let i = -9; i <= 10; i++) {
            const [r,g,b] = field(0,i/10);
            assert.ok(r > g && g > b && b < last);
            last = b;
        }
    }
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
