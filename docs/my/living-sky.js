// Only imported when the Living Sky editor is opened. Match firmware/living_sky.h.
const stops = [
    [-18, 0x081442, 0x081442],
    [-15, 0x112465, 0x152968],
    [-12, 0x293e89, 0x263d91],
    [-8, 0x6558aa, 0x7548a7],
    [-5, 0xb77eb4, 0xc45391],
    [-3, 0xf3949d, 0xf35455],
    [-0.83, 0xff9962, 0xff692e],
    [3, 0xffc38c, 0xffa451],
    [5, 0xffc6b8, 0xffb261],
    [7, 0xc2cff9, 0xffbaaa],
    [9, 0x9dd5f5, 0xb5bff9],
    [12, 0x89ccf6, 0x8ac8f4],
    [18, 0x70bff5, 0x70bff5],
    [30, 0x48aaef, 0x48aaef],
    [50, 0x2589e5, 0x2589e5]
];

export function skyAt(ms, { skyLatitude, skyLongitude }) {
    const { sin, cos, asin, atan2 } = Math;
    const rad = Math.PI / 180;
    const days = ms / 86400000 - 10957.5;
    const anomaly = (357.529 + 0.98560028 * days) * rad;
    const mean = (280.459 + 0.98564736 * days) * rad;
    const ecliptic = mean + (1.915 * sin(anomaly) + 0.020 * sin(2 * anomaly)) * rad;
    const tilt = (23.439 - 0.00000036 * days) * rad;
    const ascension = atan2(cos(tilt) * sin(ecliptic), cos(ecliptic));
    const declination = asin(sin(tilt) * sin(ecliptic));
    const hour = (ms % 86400000 / 240000 - 180 + skyLongitude) * rad + mean - ascension;
    const lat = skyLatitude * rad;
    const altitude = sin(lat) * sin(declination) + cos(lat) * cos(declination) * cos(hour);
    const elevation = asin(Math.max(-1, Math.min(1, altitude))) / rad;
    const evening = Math.max(0, Math.min(1, 0.5 + 3 * sin(hour)));
    const high = stops.findIndex(([angle]) => angle >= elevation);
    const upper = stops[high < 0 ? stops.length - 1 : high];
    const lower = stops[high - 1] || upper;
    const fraction = lower === upper ? 0 : (elevation - lower[0]) / (upper[0] - lower[0]);
    const color = "#" + [16, 8, 0].map(shift => {
        const channel = ([, am, pm]) => ((am >> shift) & 255) * (1 - evening) + ((pm >> shift) & 255) * evening;
        return Math.round(channel(lower) * (1 - fraction) + channel(upper) * fraction)
            .toString(16).padStart(2, "0");
    }).join("");
    return { color, elevation, evening };
}

const fold = text => text.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, "");

// Keep just the current initial in memory. The browser can cache the files
// independently. The actual search string never leaves the browser.
let lastKey, lastRequest;
async function cities(key) {
    if (key !== lastKey) {
        lastKey = key;
        lastRequest = fetch(new URL("./cities/" + key + ".json", import.meta.url))
            .then(response => {
                if (!response.ok) throw new Error("City list unavailable");
                return response.json();
            }).then(({ areas, cities }) => cities.map(([name, code, lat, lon, ascii]) => {
                const area = areas[code];
                const label = area.startsWith(name + ", ") ? area : name + ", " + area;
                return {
                    name: fold(name), alias: ascii && fold(ascii),
                    region: fold(area + " " + code),
                    place: { skyLocation: label, skyLatitude: lat, skyLongitude: lon }
                };
            }));
    }
    try {
        return await lastRequest;
    } catch (error) {
        if (lastKey === key) lastKey = null;
        throw error;
    }
}

export async function searchCities(text) {
    const [name, ...qualifiers] = text.split(",").map(fold);
    if (!name) return [];
    const data = await cities(/^[a-z]/.test(name) ? name[0] : "other");
    const exact = [], prefix = [];
    for (const row of data) {
        if (!row.name.startsWith(name) && !row.alias?.startsWith(name)) continue;
        if (!qualifiers.every(part => row.region.includes(part))) continue;
        if (row.name === name || row.alias === name) exact.push(row.place);
        else if (prefix.length < 6) prefix.push(row.place);
        if (exact.length === 6) break;
    }
    return exact.concat(prefix).slice(0, 6);
}

function valid(place) {
    return typeof place?.skyLocation === "string" && !!place.skyLocation.trim() &&
        new TextEncoder().encode(place.skyLocation).length <= 160 &&
        Number.isFinite(place.skyLatitude) && Math.abs(place.skyLatitude) <= 90 &&
        Number.isFinite(place.skyLongitude) && Math.abs(place.skyLongitude) <= 180;
}

export function coordinates(text) {
    if (!/^[+-]?\d+(?:\.\d+)?\s*,\s*[+-]?\d+(?:\.\d+)?$/.test(text)) return null;
    const [skyLatitude, skyLongitude] = text.split(",").map(Number);
    if (!valid({ skyLocation: text, skyLatitude, skyLongitude })) return null;
    const [lat, lon] = [skyLatitude, skyLongitude].map(n => Number(n.toFixed(3)));
    return { skyLocation: lat + ", " + lon, skyLatitude: lat, skyLongitude: lon };
}

export function openPicker(saved, signal, onChange) {
    const input = document.getElementById("skyLocation");
    const results = document.getElementById("skyResults");
    const status = document.getElementById("skyStatus");
    let timer, request = 0, active = -1;

    function reset() {
        clearTimeout(timer);
        request++;
        active = -1;
        results.replaceChildren();
        results.hidden = true;
        status.textContent = "";
        input.setAttribute("aria-expanded", "false");
        input.removeAttribute("aria-activedescendant");
    }

    function select(place) {
        reset();
        input.value = place?.skyLocation || "";
        input.blur();
        input.scrollLeft = 0;
        onChange(place);
    }

    function show(matches) {
        if (!matches.length) {
            status.textContent = "No match. Try a nearby city or enter latitude, longitude.";
            return;
        }
        for (const place of matches) {
            const option = document.createElement("li");
            option.id = "skyOption" + results.childElementCount;
            option.setAttribute("role", "option");
            option.textContent = place.skyLocation;
            option.onclick = () => select(place);
            results.append(option);
        }
        results.hidden = false;
        input.setAttribute("aria-expanded", "true");
    }

    input.addEventListener("focus", () => input.select(), { signal });
    function search() {
        reset();
        const text = input.value.trim();
        if (valid(saved) && text === saved.skyLocation) return onChange(saved);
        const point = coordinates(text);
        onChange(point);
        if (!text || point) return;
        if (/^[+\-\d. ,]+$/.test(text)) {
            status.textContent = "Enter latitude (−90 to 90), then longitude (−180 to 180).";
            return;
        }
        const id = request;
        timer = setTimeout(async () => {
            status.textContent = "Searching…";
            try {
                const matches = await searchCities(text);
                if (id !== request) return;
                status.textContent = "";
                show(matches.filter(valid));
            } catch {
                if (id === request) status.textContent = "Couldn’t load cities. Try again or enter coordinates.";
            }
        }, 180);
    }
    input.addEventListener("input", search, { signal });
    input.addEventListener("keydown", event => {
        const options = results.children;
        if (!options.length || event.isComposing) return;
        if (event.key === "Escape") return reset();
        if (event.key === "Enter") {
            event.preventDefault();
            return options[Math.max(active, 0)].click();
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        event.preventDefault();
        options[active]?.setAttribute("aria-selected", "false");
        active = event.key === "ArrowDown" ? (active + 1) % options.length :
            (active <= 0 ? options.length - 1 : active - 1);
        options[active].setAttribute("aria-selected", "true");
        options[active].scrollIntoView({ block: "nearest" });
        input.setAttribute("aria-activedescendant", options[active].id);
    }, { signal });
    signal.addEventListener("abort", reset, { once: true });
    // The field is usable during the lazy import. Keep early keystrokes and
    // keyboard focus instead of resetting the text when the module arrives.
    search();
}
