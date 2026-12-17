// node --test tools/living-sky.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { coordinates, searchCities, skyAt } from "../docs/my/living-sky.js";

test("clear sky follows UTC, longitude and seasons through polar day and night", () => {
    const equator = coordinates("0, 0");
    const noon = Date.parse("2026-06-21T12:00Z");
    assert.equal(skyAt(noon, equator).color, "#2589e5");
    assert.equal(skyAt(noon, coordinates("0, -180")).color, "#081442");
    assert.equal(skyAt(noon, coordinates("0, 180")).color, "#081442");
    assert.equal(skyAt(Date.parse("2026-03-20T06:04Z"), equator).color, "#ff9963");
    assert.equal(skyAt(Date.parse("2026-03-20T18:11Z"), equator).color, "#ff682f");
    for (const hour of [0, 6, 12, 18]) {
        const ms = noon + hour * 3600000;
        assert.ok(skyAt(ms, coordinates("90, 0")).elevation > 23);
        assert.ok(skyAt(ms, coordinates("-90, 0")).elevation < -23);
        assert.ok(skyAt(ms + 183 * 86400000, coordinates("90, 0")).elevation < -23);
    }
});

test("one location field accepts valid coordinates, including zero", () => {
    assert.deepEqual(coordinates("0, -74.00597"), {
        skyLocation: "0, -74.006", skyLatitude: 0, skyLongitude: -74.006
    });
    for (const text of ["", "0", "0,", "null,0", "91,0", "-90,-180.001", "0,0,0", "0,Infinity"]) {
        assert.equal(coordinates(text), null);
    }
});

test("autocomplete loads only the initial needed, ranks cities and handles accents", async t => {
    const files = [];
    t.mock.method(globalThis, "fetch", async url => {
        files.push(url.pathname.split("/").pop());
        return { ok: true, json: async () => JSON.parse(readFileSync(url, "utf8")) };
    });
    assert.deepEqual(await searchCities(""), []);
    const paris = await searchCities("Paris");
    assert.match(paris[0].skyLocation, /France$/);
    assert.equal((await searchCities("Paris, TX"))[0].skyLocation, "Paris, Texas, United States");
    assert.deepEqual(files, ["p.json"]);
    assert.match((await searchCities("Sao Paulo"))[0].skyLocation, /^São Paulo/);
    assert.equal((await searchCities("Tokyo"))[0].skyLocation, "Tokyo, Japan");
    assert.equal((await searchCities("Tromso"))[0].skyLocation, "Tromsø, Troms, Norway");
    assert.deepEqual(files, ["p.json", "s.json", "t.json"]);
});

// Redirect the host test's output to a file and set SKY_SAMPLES to its path.
if (process.env.SKY_SAMPLES) test("firmware frames match the PWA within one RGB step", () => {
    const lines = readFileSync(process.env.SKY_SAMPLES, "utf8").trim().split(/\r?\n/);
    assert.ok(lines.length > 16000);
    for (const line of lines) {
        const [time, lat, lon, firmware] = line.split(" ");
        const { color } = skyAt(+time, { skyLatitude: +lat, skyLongitude: +lon });
        for (const i of [0, 2, 4]) {
            const expected = parseInt(color.slice(i + 1, i + 3), 16);
            assert.ok(Math.abs(parseInt(firmware.slice(i, i + 2), 16) - expected) <= 1, line + " vs " + color);
        }
    }
});
