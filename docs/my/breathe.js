// Co-Breathe uses the same absolute phase boundaries for the petals, timers,
// and voice. The lamps independently evaluate the same curve in connections.h.
const CoBreathe = (() => {
    const el = id => document.getElementById(id);
    const now = state => Date.now() + state.breathOffset;
    const patterns = {
        "Box": [4, 4, 4, 4],
        "4-7-8": [4, 7, 8, 0],
        "Relaxed": [4, 0, 6, 0],
        "Equal": [5, 0, 5, 0]
    };
    const names = ["Breathe in", "Hold after inhale", "Breathe out", "Hold after exhale"];
    const valid = steps => Array.isArray(steps) && steps.length === 4 && steps.every((n, i) =>
        Number.isInteger(n) && n >= (i % 2 ? 0 : 2) && n <= 15);
    const cycleMs = steps => steps.reduce((a, b) => a + b) * 1000;

    function parse(payload, time) {
        const m = /^BREATHE:([1-9]\d{12}):(\d{1,3}):(\d{1,3}):(\d{1,3}):(\d{1,3}):(\d{1,3})$/.exec(payload);
        if (!m) return null;
        const [epoch, rounds, ...steps] = m.slice(1).map(Number);
        const cycle = cycleMs(steps);
        if (!rounds || !valid(steps) || cycle * rounds > 1800000) return null;
        const end = epoch + rounds * cycle;
        if (time >= end || epoch > time + 15000) return { mode: "idle" };
        return { mode: "breathe", payload, epoch, rounds, steps, cycle, end };
    }

    function frame(session, time) {
        const elapsed = time - session.epoch;
        if (elapsed < 0) return { phase: -1, label: "Get ready", level: .4, next: session.epoch, round: 0 };
        if (time >= session.end) return null;
        const round = Math.floor(elapsed / session.cycle) + 1;
        let position = elapsed % session.cycle;
        for (const [phase, seconds] of session.steps.entries()) {
            const duration = seconds * 1000;
            if (position < duration) {
                const label = phase % 2 ? "Hold" : names[phase];
                const level = phase === 1 ? 1 : phase === 3 ? .4 :
                    .7 + (phase === 0 ? -.3 : .3) * Math.cos(Math.PI * position / duration);
                return { phase, label, level, round, next: time + duration - position };
            }
            position -= duration;
        }
    }

    const pairOrder = ["A", "B", "A2", "B2"];
    const groupOrder = [...pairOrder, "C", "C2", "D", "D2", "E", "E2"];
    function transient(state, message) {
        state.client.publish(sessionTopic(state), message, { retain: false, qos: 0 });
    }

    // Estimate each lamp's one-way delivery time separately. Compare offsets
    // at the midpoint of each round trip, never raw timestamps across regions.
    function checkClocks(state, all) {
        const primary = groupOrder.find(key => key.length === 1 && state.lamps?.[key]?.online) || "A";
        const targets = new Set([all ? "A" : primary]);
        if (all && Object.keys(state.lamps).length) {
            targets.clear();
            for (const lamp of groupLamps(state)) if (lamp.online) targets.add(lamp.key);
        } else if (all) {
            targets.add("B");
            if (state.mySupLampOnline) targets.add(state.myDeviceId + "2");
            if (state.partnerSupLampOnline) targets.add(state.partnerDeviceId + "2");
        }
        const id = crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, "0");
        return new Promise(resolve => {
            const start = Date.now();
            const expected = targets.size;
            const offsets = [];
            const delays = {};
            const timer = setTimeout(finish, 1500);
            function finish() {
                clearTimeout(timer);
                if (state.breathCheck?.id === id) state.breathCheck = null;
                offsets.sort((a, b) => a - b);
                const count = offsets.length;
                const agree = count && offsets[count - 1] - offsets[0] <= 250;
                const median = agree ? Math.round((offsets[(count - 1) >> 1] + offsets[count >> 1]) / 2) : 0;
                resolve({ probe: parseInt(id, 16), start, delays, retry: !agree || count !== expected, offset: median });
            }
            state.breathCheck = { id, receive(lamp, timestamp) {
                if (!targets.delete(lamp)) return;
                const received = Date.now();
                const trip = received - start;
                if (trip >= 0 && trip <= 1500) {
                    delays[lamp] = Math.round(trip / 2);
                    if (timestamp) offsets.push(Math.round(timestamp - (start + received) / 2));
                }
                if (!targets.size) finish();
            }};
            transient(state, `BCLK?:${id}:${all ? "*" : primary}`);
        });
    }

    function receiveClock(state, payload) {
        const m = /^BCLK!:([a-f0-9]{8}):([A-E]2?):(0|[1-9]\d{12})$/.exec(payload);
        if (m && state.breathCheck?.id === m[1]) state.breathCheck.receive(m[2], Number(m[3]));
    }

    async function prepareClocks(state, key) {
        const first = await checkClocks(state, true);
        if (!first.retry || key !== attempt) return first;
        ready(state);
        transient(state, "BNTP");
        await new Promise(resolve => setTimeout(resolve, 1500));
        if (key !== attempt) return first;
        ready(state);
        const second = await checkClocks(state, true);
        // Never block a start on clock quality. Fall back to the phone's UTC
        // if the refresh didn't converge. Keep delay estimates from either pass.
        return { ...second, offset: second.retry ? 0 : second.offset, delays: { ...first.delays, ...second.delays } };
    }

    // Setup uses whole cycles so a session never cuts off the final exhale.
    let steps, rounds, attempt;
    function preview() {
        const minutes = Number(el("breathMinutes").value);
        const cycle = cycleMs(steps);
        rounds = Math.min(Math.floor(1800000 / cycle), Math.round(minutes * 60000 / cycle));
        let custom = true;
        for (const button of el("breathPresets").children) {
            const selected = patterns[button.textContent].every((n, i) => n === steps[i]);
            if (selected) custom = false;
            button.classList.toggle("active", selected);
            button.setAttribute("aria-pressed", selected);
        }
        steps.forEach((seconds, i) => {
            const row = el("breathSteps").children[i];
            row.querySelector("output").textContent = seconds ? seconds + " s" : "Off";
            const buttons = row.querySelectorAll("button");
            buttons[0].disabled = seconds === (i % 2 ? 0 : 2);
            buttons[1].disabled = seconds === 15;
        });
        el("breathLength").textContent = minutes + " min";
        el("breathSummary").textContent = `${custom ? "Custom · " : ""}${rounds} ${rounds === 1 ? "breath" : "breaths"} · ${formatMinSec(rounds * cycle)} total`;
    }

    function open() {
        const dialog = el("breathSetup");
        let prefs;
        try { prefs = JSON.parse(localStorage.getItem("ll_breathe_prefs")); } catch {}
        steps = valid(prefs?.steps) ? prefs.steps : [...patterns.Relaxed];
        el("breathMinutes").value = Number.isInteger(prefs?.minutes) ? prefs.minutes : 3;
        el("breathVoicePref").checked = prefs?.voice === true;
        el("breathError").hidden = true;
        setBusy(false);
        preview();
        dialog.showModal();
    }

    function close() {
        attempt = null;
        el("breathSetup")?.close();
    }

    function setBusy(busy) {
        el("breathOptions").disabled = el("startBreath").disabled = busy;
        el("startBreath").querySelector("span").textContent = busy ? "Syncing…" : "Start";
    }

    function ready(state) {
        if (state?.client.connected && Object.keys(state.lamps).length) {
            const problem = connectionProblem(state);
            if (problem) throw new Error(problem);
            return;
        }
        if (!state?.client.connected || !state.myLampOnline || !state.partnerLampOnline)
            throw new Error("Both lamps need to be online to start Co-Breathe.");
        if (isLampInNightMode(mySettings) || isLampInNightMode(getPartnerSettings()))
            throw new Error("Co-Breathe is unavailable during Night Mode.");
    }

    async function start() {
        const key = attempt = {};
        const uid = localStorage.getItem("ll_uid");
        const state = backgroundMqttClients[uid];
        const voice = el("breathVoicePref").checked;
        el("breathError").hidden = true;
        setBusy(true);
        try {
            ready(state);
            const [clock] = await Promise.all([prepareClocks(state, key), voice && prepareVoice()]);
            if (key !== attempt || !el("breathSetup").open || !isActiveAccountUid(uid)) return;
            ready(state);
            state.breathOffset = clock.offset;
            state.breathCheckedAt = Date.now();
            const sent = now(state);
            const epoch = sent + 3000;
            // Bind this live timing sample to one start. Keeping it separate
            // preserves the retained BREATHE format for reconnects and beta.2.
            // The probe gives each lamp a local time reference even when the
            // start command spends longer in transit than the clock check did.
            const lampOrder = groupOwners(state).some(id => id > "B") ? groupOrder : pairOrder;
            transient(state, ["BTIME", sent, epoch, clock.start + clock.offset, clock.probe,
                ...lampOrder.map(id => clock.delays[id] ?? 0)].join(":"));
            const payload = ["BREATHE", epoch, rounds, ...steps].join(":");
            if (!publishConnection(uid, payload)) throw new Error("Reconnect to the lamp network and try again.");
            try {
                localStorage.setItem("ll_breathe_prefs", JSON.stringify({ steps, minutes: Number(el("breathMinutes").value), voice }));
            } catch {}
            if (voice && activeBreath?.payload === payload) {
                el("breathAudio").checked = true;
                scheduleVoice();
            }
            switchTab("partner");
        } catch (error) {
            if (attempt !== key) return;
            el("breathError").textContent = error.message;
            el("breathError").hidden = false;
        } finally {
            if (key === attempt) setBusy(false);
            if (voice && (!attempt || attempt === key) && !el("breathAudio").checked) setVoicePlayback(false);
        }
    }

    function stop(uid, event) {
        event?.stopPropagation();
        if (backgroundMqttClients[uid]?.breath && publishConnection(uid, "OFF")) showToast("Co-Breathe session ended.");
    }

    // iOS treats Web Audio as ambient sound by default, so the silent switch
    // mutes it. Request media playback only while this phone has opted in.
    let previousAudioType;
    function setVoicePlayback(enabled) {
        try {
            const session = navigator.audioSession;
            if (!session) return;
            if (enabled) {
                if (session.type === "playback") return;
                previousAudioType = session.type;
                session.type = "playback";
            } else if (previousAudioType != null && session.type === "playback") {
                session.type = previousAudioType;
            }
        } catch {} // Some browsers expose the API but reject type changes.
        finally {
            if (!enabled) previousAudioType = undefined;
        }
    }

    // Decode once on a local user gesture. A remote start is always silent
    // until this phone opts in. Never use the browser's system speech voice.
    let context, clips, loading, nextCue, voiceTimer;
    const sources = new Set();
    async function prepareVoice() {
        try {
            setVoicePlayback(true);
            context ??= new (window.AudioContext || window.webkitAudioContext)();
            await context.resume();
            loading ??= Promise.all(["in", "hold", "out"].map(async name => {
                const result = await fetch(`audio/${name}.wav`);
                if (!result.ok) throw new Error();
                return context.decodeAudioData(await result.arrayBuffer());
            }));
            clips = await loading;
        } catch {
            loading = null;
            throw new Error("Voice guidance couldn’t load. Try again or turn it off to continue.");
        }
    }

    function clearCues() {
        clearTimeout(voiceTimer);
        for (const node of sources) node.stop();
        sources.clear();
        nextCue = null;
    }

    function clearVoice() {
        clearCues();
        setVoicePlayback(false);
    }

    // Queue against the audio clock ahead of each boundary. If the page was
    // suspended, skip missed cues instead of playing them in a burst.
    function scheduleVoice() {
        clearTimeout(voiceTimer);
        if (!current || !clips || !el("breathAudio").checked || document.hidden) return;
        const time = now(current);
        const session = current.breath;
        if (!session || time >= session.end) return;
        if (context.state === "running") {
            if (nextCue == null || nextCue < time) nextCue = frame(session, time).next;
            const latency = (context.outputLatency || 0) + (context.baseLatency || 0);
            while (nextCue < session.end && nextCue <= time + 2500) {
                const { phase, next } = frame(session, nextCue);
                const node = context.createBufferSource();
                node.buffer = clips[phase === 3 ? 1 : phase];
                node.connect(context.destination);
                sources.add(node);
                node.onended = () => sources.delete(node);
                node.start(Math.max(context.currentTime, context.currentTime + (nextCue - time) / 1000 - latency));
                nextCue = next;
            }
        }
        voiceTimer = setTimeout(scheduleVoice, 300);
    }

    async function toggleVoice() {
        const session = activeBreath;
        if (!el("breathAudio").checked) return clearVoice();
        clearCues();
        try {
            await prepareVoice();
            if (activeBreath === session && session) scheduleVoice();
        } catch (error) {
            if (activeBreath !== session) return;
            el("breathAudio").checked = false;
            clearVoice();
            showToast(error.message, "error");
        }
    }

    let current, animation, wakeLock;
    async function keepAwake() {
        if (!current || document.hidden || !navigator.wakeLock || wakeLock) return;
        try {
            const lock = await navigator.wakeLock.request("screen");
            if (!current || document.hidden || wakeLock) return lock.release();
            wakeLock = lock;
            lock.addEventListener("release", () => { if (wakeLock === lock) wakeLock = null; });
        } catch {} // Battery saver may disallow the request.
    }

    function groupLabel(state) {
        const time = now(state);
        const step = frame(state.breath, time);
        return step ? `${step.label} · ${Math.ceil((step.next - time) / 1000)}s` : "Done";
    }

    let lastPaint = 0;
    function draw(tick = performance.now()) {
        if (!current || document.hidden) return;
        const time = now(current);
        const step = frame(activeBreath, time);
        if (!step) {
            applyConnection(current, "OFF");
            return;
        }
        const canvas = el("breathScene");
        if (tick - lastPaint >= 32 && canvas.getClientRects().length) {
            LampScenes.paintBreath(canvas, (time - activeBreath.epoch) / 1000, step.level);
            lastPaint = tick;
        }
        const instruction = el("breathInstruction");
        if (instruction.textContent !== step.label) instruction.textContent = step.label;
        const seconds = Math.ceil((step.next - time) / 1000) + "s";
        if (el("breathSeconds").textContent !== seconds) el("breathSeconds").textContent = seconds;
        const remaining = formatMinSec(activeBreath.end - Math.max(time, activeBreath.epoch));
        const progress = step.round ? `Breath ${step.round} of ${activeBreath.rounds} · ${remaining} left` :
            `${activeBreath.rounds} ${activeBreath.rounds === 1 ? "breath" : "breaths"} · ${remaining} total`;
        if (el("breathProgress").textContent !== progress) el("breathProgress").textContent = progress;
        animation = requestAnimationFrame(draw);
    }

    function setView(active) {
        el("partnerSendContainer").style.display = active ? "none" : "";
        el("partnerBreatheContainer").hidden = !active;
        const nav = el("navSend");
        nav.classList.toggle("breathe-active", active);
        nav.querySelector("use").setAttribute("href", active ? "#i-air" : "#i-send");
        nav.querySelector("span").textContent = active ? "Breathe" : "Send";
        if (el("view-partner").classList.contains("active")) el("pageTitle").textContent = getPartnerPageTitle();
    }

    function activate(state) {
        current = state;
        activeBreath = state.breath;
        el("breathAudio").checked = false;
        setView(true);
        draw();
        keepAwake();
    }

    async function sync(state) {
        if (!state.client.connected || state.breathCheck || Math.abs(Date.now() - state.breathCheckedAt) < 30000) return;
        const session = state.breath;
        const previous = state.breathOffset;
        try {
            const sample = await checkClocks(state, false);
            if (state.breath !== session || sample.retry) return;
            state.breathOffset = sample.offset;
            state.breathCheckedAt = Date.now();
            if (current === state && Math.abs(state.breathOffset - previous) > 30) {
                clearCues();
                scheduleVoice();
            }
            scheduleGroupTimer(state);
        } catch {} // A may be offline on a retained session. Keep the existing clock.
    }

    function deactivate() {
        if (!current) return;
        cancelAnimationFrame(animation);
        clearVoice();
        el("breathAudio").checked = false;
        wakeLock?.release();
        wakeLock = current = activeBreath = null;
        setView(false);
        setDashboardSignalsMode("signals");
    }

    function init() {
        for (const [name, values] of Object.entries(patterns)) {
            const button = document.createElement("button");
            button.type = "button";
            button.className = "pomo-chip";
            button.textContent = name;
            button.onclick = () => { steps = [...values]; preview(); };
            el("breathPresets").append(button);
        }
        names.forEach((name, i) => {
            const row = document.createElement("div");
            row.className = "pomo-control-header";
            row.innerHTML = `<span>${name}</span>
                <div class="pomo-stepper">
                    <button type="button" class="pomo-step-btn" aria-label="Decrease ${name.toLowerCase()}">−</button>
                    <output class="pomo-val" aria-label="${name}"></output>
                    <button type="button" class="pomo-step-btn" aria-label="Increase ${name.toLowerCase()}">+</button>
                </div>`;
            row.querySelectorAll("button").forEach((button, n) => {
                button.onclick = () => { steps[i] += n ? 1 : -1; preview(); };
            });
            el("breathSteps").append(row);
        });
        el("breathMinutes").oninput = preview;
        el("breathSetup").onclose = () => {
            attempt = null;
            if (!el("breathAudio").checked) setVoicePlayback(false);
        };
        el("startBreath").onclick = start;
        el("stopBreath").onclick = () => stop(current.uid);
        el("breathAudio").onchange = toggleVoice;
        document.addEventListener("visibilitychange", () => {
            if (!current) return;
            cancelAnimationFrame(animation);
            clearVoice();
            if (document.hidden) return;
            sync(current);
            draw();
            keepAwake();
            if (el("breathAudio").checked) toggleVoice();
        });
    }

    // This script follows the dialog markup. A deferred script loader can run
    // it after DOMContentLoaded, so build the controls as soon as it runs.
    init();
    return { open, close, activate, deactivate, stop, parse, frame, now, sync, receiveClock, groupLabel };
})();
