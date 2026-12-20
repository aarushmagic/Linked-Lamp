import { fitProfile, hex, paletteColors, tests } from "./color-profile.js?v=3";
import { CalibrationLink } from "./calibration-link.js?v=2";

const el = id => document.getElementById("cal" + id);
const page = document.getElementById("calibration");
const pendingKey = "ll_calibration_pending";
let account, link, target, phase, busy, retry, saved, idleTimer;
let matches, step, choice, nearbyCenter, mode, profile;
const examples = ["ff9140", "ffd65a", "b4ff4c", "46ff97", "26d5ff", "636aff", "ad56ff",
    "ff3794", "ff635a", "ffb89b", "fdf0c9", "9fffea", "caaeff", "ffffff"];

// Queue only genuinely new additions. A login by pasted ID reloads the PWA
// between adding the group and opening the prompt.
function onAdd(uid) {
    if (uid && !loadAccounts()?.some(a => a.uid === uid)) sessionStorage.setItem(pendingKey, uid);
}

function offerPending() {
    const uid = sessionStorage.getItem(pendingKey);
    sessionStorage.removeItem(pendingKey);
    if (uid) offer(uid);
}

function offer(uid) {
    if (!calibrationAvailable(uid)) return;
    const decoded = decodeUID(uid);
    if (!decoded || !loadAccounts()?.some(a => a.uid === uid)) return;
    const key = "ll_calibration_offered_" + JSON.stringify([decoded.s, decoded.u, decoded.id.toUpperCase()]);
    if (localStorage.getItem(key)) return;
    el("Accept").onclick = () => {
        el("Offer").close();
        navigateToGroup(uid);
        openPage(uid);
    };
    el("Later").onclick = () => el("Offer").close();
    el("Offer").showModal();
    localStorage.setItem(key, "1");
}

window.LampCalibration = { onAdd, offerPending, offer, leave: () => closePage(false) };

function notice(message = "") {
    el("Notice").textContent = message;
    el("Notice").hidden = !message;
}

function controls() {
    for (const control of page.querySelectorAll("section button, section input, section select"))
        control.disabled = busy || !!retry;
    for (const button of el("Targets").children) button.disabled = busy;
    el("Back").disabled = busy && (phase === "Review" || !el("Delete").hidden && phase === "Intro");
    el("Retry").hidden = !retry;
    if (phase === "Match") {
        el("Next").disabled ||= !choice;
        el("Prev").disabled ||= step === 0;
    }
}

function show(next) {
    for (const section of page.querySelectorAll("section")) section.hidden = section !== el(next);
    phase = next;
    page.scrollTop = 0;
}

function fail(message, action) {
    clearTimeout(idleTimer);
    notice(message);
    retry = action;
    controls();
    page.scrollTop = 0;
}

// The link belongs to one physical lamp. Ignore late results after exiting or
// changing lamps, including a delayed SUBACK or a timed-out save.
async function run(action, recover = action) {
    if (busy || !link) return;
    const current = link;
    busy = true;
    clearTimeout(idleTimer);
    retry = null;
    controls();
    notice();
    try {
        await action(current);
        if (link !== current) return;
        if (current.testing) {
            idleTimer = setTimeout(() => fail("The lamp paused after two minutes. Resume this color to continue.", resume), 120000);
        }
    } catch (error) {
        if (link === current) fail(error.message, recover);
    } finally {
        if (link === current) {
            busy = false;
            controls();
        }
    }
}

function intro(message = "") {
    show("Intro");
    el("Saved").textContent = saved
        ? "A calibration is saved. Tests use factory colors. Your current calibration stays safe until you save a replacement."
        : "Your lamp uses factory colors. You can preview the changes before saving.";
    el("Delete").hidden = !saved;
    notice(message);
}

async function query(current) {
    notice("Checking this lamp…");
    const result = await current.send("Q");
    if (current !== link) return;
    saved = result;
    intro();
}

function targets() {
    el("Targets").hidden = !account.hasMySupLamp;
    Array.from(el("Targets").children).forEach((button, i) =>
        button.setAttribute("aria-pressed", i + 1 === target));
}

function selectLamp(number) {
    if (number === target || !canLeave()) return;
    clearTimeout(idleTimer);
    link?.close();
    target = number;
    targets();
    show("Intro");
    matches = [];
    el("Saved").textContent = "";
    el("Delete").hidden = true;
    const topic = buildAccountTopic(account.delim, account.mqttUser, account.myDeviceId, "calibration");
    link = new CalibrationLink(account.client, topic, target);
    run(query);
}

function statusChanged(topic, message) {
    const secondary = topic === buildAccountSupTopic(account.delim, account.mqttUser, account.myDeviceId);
    if (secondary) {
        targets();
        if (target === 2 && !account.hasMySupLamp) return closePage();
    }
    const primary = topic === buildAccountTopic(account.delim, account.mqttUser, account.myDeviceId, "status");
    if ((target === 2 ? secondary : primary) && !message.toString().startsWith("ONLINE")) disconnected();
}

function disconnected() {
    if (!busy && !retry && link.testing)
        fail("Connection lost. Resume this color when the lamp is online.", resume);
}

function connected() {
    if (phase === "Intro" && !busy && !link.testing) run(query);
}

function openPage(uid) {
    account = backgroundMqttClients[uid];
    if (!account || page.open) return;
    account.client.on("message", statusChanged);
    account.client.on("connect", connected);
    account.client.on("close", disconnected);
    page.showModal();
    history.pushState({ calibration: true }, "", "#calibration");
    selectLamp(1);
}

function canLeave() {
    if (link?.pending?.op === "S" || link?.pending?.op === "D") return false;
    return phase !== "Match" && phase !== "Review" ||
        confirm("Discard these matches and return to the saved lamp colors?");
}

function closePage(back = true) {
    if (!page.open) return;
    clearTimeout(idleTimer);
    account.client.removeListener("message", statusChanged);
    account.client.removeListener("connect", connected);
    account.client.removeListener("close", disconnected);
    link?.close();
    account = link = phase = target = retry = null;
    busy = false;
    page.close();
    if (back && history.state?.calibration) history.back();
}

document.getElementById("calibrationLink").onclick = event => {
    event.preventDefault();
    document.getElementById("themeDialog").close();
    const current = Object.values(backgroundMqttClients).find(state => state.client === mqttClient);
    if (current) openPage(current.uid);
};
el("Back").onclick = () => { if (canLeave()) closePage(); };
page.addEventListener("cancel", event => {
    event.preventDefault();
    el("Back").click();
});
window.addEventListener("popstate", () => {
    if (!page.open) return;
    if (canLeave()) closePage(false);
    else history.pushState({ calibration: true }, "", "#calibration");
});
window.addEventListener("pagehide", () => closePage(false));
Array.from(el("Targets").children).forEach((button, i) => button.onclick = () => selectLamp(i + 1));
el("Retry").onclick = () => run(retry);
el("Delete").onclick = () => {
    if (!confirm("Delete this lamp’s saved calibration and restore factory colors?")) return;
    run(async current => {
        const result = await current.send("D");
        if (current !== link) return;
        saved = result;
        intro("Factory colors restored.");
    }, query);
};

function swatch(rgb, active, click) {
    const button = document.createElement("button");
    button.style.backgroundColor = "#" + rgb;
    button.setAttribute("aria-label", "#" + rgb.toUpperCase());
    button.setAttribute("aria-pressed", active);
    button.onclick = click;
    return button;
}

function displayColor(element, rgb) {
    element.style.backgroundColor = "#" + rgb;
    const [r, g, b] = rgb.match(/../g).map(c => parseInt(c, 16));
    element.style.color = r * .299 + g * .587 + b * .114 > 145 ? "#161616" : "#fff";
    element.textContent = "#" + rgb.toUpperCase();
}

function choose(rgb) {
    choice = rgb;
    if (choice) displayColor(el("Choice"), hex(choice));
    else {
        el("Choice").removeAttribute("style");
        el("Choice").textContent = "Select a shade";
    }
    for (const button of el("Grid").children)
        button.setAttribute("aria-pressed", !!choice && button.getAttribute("aria-label") === "#" + hex(choice).toUpperCase());
    el("Next").disabled = !choice || busy || !!retry;
}

// Nearby covers 120 degrees including pink, red and yellow for orange.
// The full wheel can move the center anywhere, then refine repeatedly.
function grid(kind, center = choice || tests[step].rgb) {
    if (kind === "near") nearbyCenter = center;
    const wide = kind === "wide", fine = kind === "fine";
    const buttons = paletteColors(center, kind).map(rgb => swatch(hex(rgb), false, () => {
        // Keep the fine grid still while comparing individual shades.
        if (fine) return choose(rgb);
        choice = rgb;
        grid(wide ? "near" : "fine");
    }));
    el("Grid").replaceChildren(...buttons);
    el("Question").textContent = fine ? "Fine-tune your match" : "Which color matches the lamp?";
    el("Wide").hidden = wide;
    el("Nearby").hidden = kind === "near";
    el("Fine").textContent = fine ? "Recenter" : "Fine-tune";
    choose(choice);
}

function match(index) {
    step = index;
    choice = matches[index] || null;
    el("Count").textContent = "Color " + (index + 1) + " of " + tests.length;
    el("Level").textContent = tests[index].peak === 90 ? "35% brightness" : "Full brightness";
    el("Progress").max = tests.length;
    el("Progress").value = index + 1;
    el("Next").textContent = index + 1 === tests.length ? "Preview" : "Next";
    grid("near", tests[index].rgb);
    show("Match");
}

function testColor(index) {
    run(async current => {
        await current.send("T", tests[index].value);
        if (current === link) match(index);
    });
}

el("Wide").onclick = () => grid("wide");
el("Nearby").onclick = () => grid("near", nearbyCenter);
el("Fine").onclick = () => grid("fine");
el("Start").onclick = () => {
    matches = [];
    profile = null;
    testColor(0);
};
el("Prev").onclick = () => testColor(step - 1);
el("Next").onclick = () => {
    matches[step] = choice;
    if (step + 1 < tests.length) return testColor(step + 1);
    profile = fitProfile(matches);
    mode = "V";
    el("Custom").value = "#" + examples[0];
    el("Brightness").value = "153";
    run(current => preview(current, true), resume);
};

async function preview(current, upload = false) {
    const rgb = el("Custom").value.slice(1);
    const color = rgb.match(/../g).map(c => parseInt(c, 16) / 255);
    const body = hex(color, Number(el("Brightness").value));
    if (upload) await current.send("P", body + profile);
    if (!upload || mode !== "V") await current.send(mode, body);
    if (current !== link) return;
    displayColor(el("Reference"), rgb);
    el("Examples").replaceChildren(...examples.map(value => swatch(value, value === rgb, () => {
        el("Custom").value = "#" + value;
        run(c => preview(c), resume);
    })));
    for (const button of el("Compare").children) {
        button.hidden = button.dataset.mode === "R" && !saved;
        button.setAttribute("aria-pressed", button.dataset.mode === mode);
    }
    show("Review");
}

async function resume(current) {
    await current.send("T", tests[step].value);
    if (current !== link) return;
    if (phase === "Review" || (step === tests.length - 1 && matches[step] && profile))
        await preview(current, true);
}

for (const button of el("Compare").children) {
    button.onclick = () => {
        if (mode === button.dataset.mode) return;
        mode = button.dataset.mode;
        run(c => preview(c), resume);
    };
}
el("Custom").onchange = el("Brightness").onchange = () => run(c => preview(c), resume);
el("Edit").onclick = () => {
    profile = null;
    testColor(tests.length - 1);
};
el("Ignore").onclick = () => run(async current => {
    await current.send("X");
    if (current === link) intro(saved ? "Previous calibration kept." : "Factory colors kept.");
});
function savedOnLamp(current) {
    if (current !== link) return;
    saved = true;
    intro("Calibration saved on this lamp.");
}

async function verifySave(current) {
    const matchesSaved = await current.send("C", profile);
    if (current !== link) return;
    if (matchesSaved) {
        await current.send("X");
        savedOnLamp(current);
    } else {
        await resume(current);
        if (current === link) notice("Changes are still in preview. Save again to keep them.");
    }
}

el("Save").onclick = () => run(async current => {
    try {
        await current.send("S");
    } catch {
        throw new Error("Save wasn’t confirmed. Try again to check what’s on the lamp.");
    }
    savedOnLamp(current);
}, verifySave);
