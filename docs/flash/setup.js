(() => {
    "use strict";

    const $ = id => document.getElementById(id);
    const serial = window.LinkedLampFlasher.isWebSerialSupported();
    const steps = ["Broker", "People", "Flash", "Dashboards"];
    const max = LampGroup.ids.length;
    let connection, scan, people = [];
    let queue = [], index = 0, busy = false, manual = !serial;

    function element(tag, text, className) {
        const el = document.createElement(tag);
        if (text) el.textContent = text;
        if (className) el.className = className;
        return el;
    }

    function button(text, className, action) {
        const el = element("button", text, className);
        el.type = "button";
        el.addEventListener("click", action);
        return el;
    }

    const indicators = steps.map((label, i) => {
        const step = element("div", "", "step-indicator");
        step.setAttribute("role", "listitem");
        step.append(element("span", String(i + 1), "step-circle"), element("span", label, "step-label"));
        $("stepperContainer").append(step);
        return step;
    });

    function show(step, initial = false) {
        const cards = [...document.querySelectorAll(".setup-card")];
        const active = $("step-" + step);
        const position = cards.indexOf(active);
        cards.forEach(card => card.classList.toggle("active", card === active));
        indicators.forEach((item, i) => {
            item.classList.toggle("active", i === position);
            item.classList.toggle("completed", i < position);
            if (i === position) item.setAttribute("aria-current", "step");
            else item.removeAttribute("aria-current");
        });
        $("browserBanner").hidden = serial || step !== "broker";
        if (step !== "flash") $("config").textContent = "";
        if (step !== "finish") $("dashboards").replaceChildren();
        if (initial) return;
        const heading = active.querySelector("h2");
        heading.tabIndex = -1;
        heading.focus({ preventScroll: true });
        if (window.innerWidth > 800) window.scrollTo(0, 0);
        else $("stepperContainer").scrollIntoView({ block: "start" });
    }

    for (const toggle of document.querySelectorAll(".info-toggle")) {
        toggle.onclick = () => {
            const help = $(toggle.getAttribute("aria-controls"));
            const open = help.style.display === "none";
            help.style.display = open ? "block" : "none";
            toggle.setAttribute("aria-expanded", String(open));
        };
    }
    $("showPassword").onclick = () => {
        const input = $("in_mqtt_pw");
        input.type = input.type === "password" ? "text" : "password";
        $("showPassword").textContent = input.type === "password" ? "Show" : "Hide";
    };
    document.querySelector(".delimiter").onclick = event => {
        const input = $("in_mqtt_delimiter");
        input.value = input.value === "/" ? "_" : "/";
        event.currentTarget.setAttribute("aria-pressed", String(input.value === "_"));
    };
    $("in_mqtt_url").oninput = () => {
        $("in_ws_url").placeholder = $("in_mqtt_url").value.trim() || "broker.example.com";
    };

    function readConnection() {
        const user = $("in_mqtt_user").value.trim();
        if (!user || /[+#]/.test(user)) throw new Error("Enter a username without + or #.");
        const server = LampGroup.endpoint($("in_mqtt_url").value, $("in_mqtt_port").value || 8883);
        const ws = LampGroup.endpoint($("in_ws_url").value.trim() || server.host, $("in_ws_port").value || 8084);
        return {
            mqttServer: server.host, mqttPort: server.port, mqttUser: user,
            mqttPass: $("in_mqtt_pw").value, delimiter: $("in_mqtt_delimiter").value,
            wsServer: ws.host + ":" + ws.port
        };
    }

    $("step-broker").onsubmit = async event => {
        event.preventDefault();
        if ($("checkBroker").disabled) return;
        $("brokerError").hidden = true;
        try {
            const next = readConnection();
            if (JSON.stringify(next) !== JSON.stringify(connection)) people = [];
            connection = next;
        } catch (err) {
            $("brokerError").textContent = err.message;
            $("brokerError").hidden = false;
            return;
        }
        const button = $("checkBroker");
        const label = [...button.childNodes];
        button.replaceChildren(element("span", "", "spinner"), "Looking for lamps…");
        const controls = [...$("step-broker").querySelectorAll("input, button")];
        controls.forEach(el => el.disabled = true);
        scan = await LampGroup.discover(connection, window.mqtt);
        controls.forEach(el => el.disabled = false);
        button.replaceChildren(...label);
        if (scan.error) {
            $("mqttWarningErrorDetail").textContent = scan.error;
            $("modalWsUrlDisplay").textContent = "wss://" + connection.wsServer + "/mqtt";
            $("modalWsPort").textContent = connection.wsServer.split(":")[1];
            $("mqttWarningModal").showModal();
        } else {
            useScan();
        }
    };

    $("reviewBroker").onclick = () => $("mqttWarningModal").close();
    $("skipCheck").onclick = () => {
        $("mqttWarningModal").close();
        useScan();
    };
    function useScan() {
        people = LampGroup.roster(scan.people, people);
        $("scanWarning").hidden = !scan.error && !scan.partial;
        $("missing").open = !!scan.error || scan.partial;
        openPeople();
    }

    function openPeople() {
        renderPeople();
        show("people");
    }

    function updateAction() {
        const pending = LampGroup.queue(people);
        $("startSetup").textContent = pending.length
            ? "Set up " + pending.length + (pending.length === 1 ? " lamp" : " lamps")
            : "View dashboards";
    }

    function personRow(person) {
        const { id, name, kind } = person;
        const row = element("div", "", "person");
        const label = element("label", "Lamp " + id);
        row.append(label);
        if (kind === "new" || (person.needsName && person.selected)) {
            const input = element("input");
            input.id = "name-" + id;
            input.type = "text";
            input.placeholder = "First name";
            input.maxLength = 40;
            input.required = true;
            input.pattern = ".*\\S.*";
            input.autocomplete = "off";
            input.value = name;
            input.oninput = () => person.name = input.value.trim();
            label.htmlFor = input.id;
            row.append(input);
        } else {
            const summary = element("div", "", "person-name");
            summary.append(element("strong", name || "Already set up"));
            if (kind === "done") summary.append(element("span", "Flashed", "success"));
            else if (person.second) summary.append(element("span", "2 lamps", "hint"));
            row.append(summary);
        }

        if (kind !== "new") {
            const choice = element("label", "", "flash-choice");
            const check = element("input");
            check.type = "checkbox";
            check.checked = !!person.selected;
            check.setAttribute("aria-label", "Set up a lamp for " + (name || "Lamp " + id));
            check.onchange = () => {
                person.selected = check.checked;
                if (!person.name || person.needsName) {
                    person.needsName = true;
                    if (!person.selected) person.name = "";
                    renderPeople();
                    if (person.selected) $("name-" + id).focus();
                } else updateAction();
            };
            choice.append(check, "Set up");
            row.append(choice);
        } else if (people.length > 2 && (id > "B" || people.filter(p => p.kind !== "new").length >= 2)) {
            const remove = button("Remove", "remove-person", () => {
                people = people.filter(item => item !== person);
                renderPeople();
                $("addPerson").focus();
            });
            remove.setAttribute("aria-label", "Remove Lamp " + id);
            row.append(remove);
        }
        return row;
    }

    function renderPeople() {
        const existing = people.filter(p => p.kind !== "new");
        $("groupCount").textContent = people.length + " of " + max + " people";
        if (existing.length === max) {
            $("groupIntro").textContent = "All five people are set up. You can view their dashboards or reflash a lamp.";
        } else if (existing.length) {
            $("groupIntro").textContent = "Add someone to set up just their lamp. Everyone here keeps their dashboard link.";
        } else {
            $("groupIntro").textContent = "Enter a name for each person. You can add more people now or come back later.";
        }
        $("existingHelp").hidden = !existing.length;
        $("upgradeNotice").hidden = !existing.some(p => p.legacy);
        $("people").replaceChildren(...people.map(personRow));
        $("addPerson").hidden = people.length >= max;
        $("missing").hidden = existing.length === max && !existing.some(p => p.kind === "reserved");
        $("reservedLetters").replaceChildren(...LampGroup.ids.map(id => {
            const p = people.find(person => person.id === id);
            const choice = element("label");
            const check = element("input");
            check.type = "checkbox";
            check.checked = !!p && p.kind !== "new";
            check.disabled = check.checked && p.kind !== "reserved";
            check.id = "reserve-" + id;
            check.onchange = () => {
                if (check.checked) {
                    if (p) p.kind = "reserved";
                    else people.push({ id, name: "", kind: "reserved", hwType: "pcb" });
                } else if (id <= "B" || p.name) {
                    p.kind = "new";
                    p.selected = false;
                } else {
                    people = people.filter(item => item !== p);
                }
                people = LampGroup.roster([], people);
                renderPeople();
                $(check.id).focus();
            };
            choice.append(check, "Lamp " + id);
            return choice;
        }));
        updateAction();
    }

    function addPerson() {
        const id = LampGroup.addPerson(people);
        if (!id) return;
        renderPeople();
        $("name-" + id).focus();
    }
    $("addPerson").onclick = addPerson;
    $("backToBroker").onclick = () => show("broker");

    $("step-people").onsubmit = event => {
        event.preventDefault();
        queue = LampGroup.queue(people);
        index = 0;
        if (queue.length) showLamp();
        else finish();
    };

    const hardwareInputs = [...$("hardware").querySelectorAll("input")];
    for (const input of hardwareInputs) {
        input.onchange = () => {
            queue[index].hwType = input.value;
            if (manual) manualConfig(queue[index]);
        };
    }

    function manualConfig({ id, name, hwType }) {
        const c = connection;
        $("firmwareFolder").textContent = "firmware/" + hwType;
        $("config").textContent = window.LinkedLampFlasher.generateConfigJSON(
            id, c.mqttServer, c.mqttPort, c.mqttUser, c.mqttPass, name, c.delimiter,
            people.some(p => p.legacy)
        );
    }

    function showLamp() {
        const person = queue[index];
        const next = queue[index + 1];
        const version = window.LINKED_LAMP_VERSIONS?.stable;
        $("flashPosition").textContent = "Lamp " + (index + 1) + " of " + queue.length +
            (version ? "  ·  Firmware v" + version : "");
        $("flashTitle").textContent = "Flash Lamp " + person.id + " for " + person.name;
        $("plugIn").textContent = manual ? "Choose the hardware you built for this lamp." :
            "Connect only this lamp’s ESP32 with a USB data cable.";
        for (const input of hardwareInputs) {
            input.disabled = false;
            input.checked = input.value === person.hwType;
        }
        $("manualSetup").hidden = !manual;
        $("usbSetup").hidden = manual;
        if (manual) manualConfig(person);
        else $("config").textContent = "";
        $("log").replaceChildren();
        for (const id of ["flashProgress", "usbHelp", "success"]) $(id).classList.remove("active");
        $("flashError").hidden = true;
        $("connectFlash").hidden = false;
        $("connectFlash").textContent = "Connect & flash";
        $("switchPath").hidden = !serial;
        $("switchPath").textContent = manual ? "Switch to USB flashing" : "Switch to manual setup";
        $("nextLamp").hidden = !manual;
        $("skipLamp").hidden = false;
        $("nextLamp").textContent = manual ? "I’ve flashed Lamp " + person.id :
            next ? "Next lamp (" + next.id + ")" : "View dashboards";
        show("flash");
    }

    function complete(person) {
        person.kind = "done";
        person.selected = false;
        person.needsName = false;
    }

    $("backToPeople").onclick = openPeople;
    $("switchPath").onclick = () => {
        manual = !manual;
        showLamp();
    };
    function advance() {
        if (++index < queue.length) showLamp();
        else finish();
    }
    $("skipLamp").onclick = advance;
    $("nextLamp").onclick = () => {
        if (manual) complete(queue[index]);
        advance();
    };

    function progress(pct) {
        $("percent").textContent = pct + "%";
        $("bar").style.width = pct + "%";
    }
    function log(text) {
        const output = $("log");
        output.append(element("div", text, text.startsWith("✓") ? "success" : ""));
        output.scrollTop = output.scrollHeight;
    }

    window.addEventListener("beforeunload", event => {
        if (!busy) return;
        event.preventDefault();
        event.returnValue = true;
    });

    $("connectFlash").onclick = async () => {
        if (busy) return;
        busy = true;
        const person = queue[index];
        const controls = [$("connectFlash"), $("backToPeople"), $("switchPath"), $("skipLamp"), ...hardwareInputs];
        controls.forEach(el => el.disabled = true);
        $("flashProgress").classList.add("active");
        $("usbHelp").classList.remove("active");
        $("flashError").hidden = true;
        $("log").replaceChildren();
        progress(0);
        try {
            await window.LinkedLampFlasher.flashESP32({
                ...connection, deviceId: person.id, hwType: person.hwType, ownerName: person.name,
                legacyPair: people.some(p => p.legacy)
            }, log, progress);
            complete(person);
            $("unplug").textContent = "Unplug Lamp " + person.id + (queue[index + 1]
                ? " before connecting Lamp " + queue[index + 1].id + "." : ".");
            $("success").classList.add("active");
            $("nextLamp").hidden = false;
            $("connectFlash").hidden = $("switchPath").hidden = $("skipLamp").hidden = true;
            $("nextLamp").focus();
        } catch (err) {
            $("flashError").textContent = err.message;
            $("flashError").hidden = false;
            $("connectFlash").textContent = "Retry";
            if (err.message.includes("No serial port selected")) $("usbHelp").classList.add("active");
        } finally {
            busy = false;
            controls.forEach(el => el.disabled = false);
            if (person.kind === "done" && !person.selected) hardwareInputs.forEach(el => el.disabled = true);
        }
    };

    async function copy(text, control) {
        const original = control.textContent;
        control.disabled = true;
        try {
            await navigator.clipboard.writeText(text);
            control.textContent = "Copied";
            control.classList.add("copied");
        } catch {
            window.prompt("Copy this private information", text);
        }
        setTimeout(() => {
            control.textContent = original;
            control.classList.remove("copied");
            control.disabled = false;
        }, 1800);
    }

    $("copyConfig").onclick = event => copy($("config").textContent, event.currentTarget);

    function dashboard(person) {
        const id = person.id;
        const name = person.name || "Lamp " + id;
        const uid = LampGroup.dashboardId(connection, id);
        const url = new URL("my/#uid=" + uid, location.href).href;
        const block = element("section");
        const box = element("div", "", "url-display");
        const heading = element("h3");
        const link = element("a", name + " ↗");
        link.setAttribute("aria-label", "Open dashboard for " + name + " in a new tab");
        link.href = url;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        heading.append(link);
        if (person.name) heading.append(element("span", "Lamp " + id, "hint"));
        const actions = element("div");
        const error = element("p", "", "error");
        error.setAttribute("role", "alert");
        error.hidden = true;
        const download = button("Download manual", "copy-btn", async () => {
            download.textContent = "Generating…";
            download.disabled = true;
            error.hidden = true;
            try {
                await window.LinkedLampManual.generateManual(name, uid);
            } catch {
                error.textContent = "Couldn’t create this manual. Try again or copy the dashboard link.";
                error.hidden = false;
            } finally {
                download.disabled = false;
                download.textContent = "Download manual";
            }
        });
        actions.append(button("Copy link", "copy-btn", e => copy(url, e.currentTarget)),
            button("Copy UID", "copy-btn", e => copy(uid, e.currentTarget)), download);
        box.append(heading, actions);
        block.append(box, error);
        return block;
    }

    function finish() {
        const skipped = LampGroup.queue(people).map(person => "Lamp " + person.id);
        $("skippedNotice").hidden = !skipped.length;
        $("skippedNotice").textContent = "You skipped " + skipped.join(", ") +
            ". Save the links now and use the same letters when you flash later.";
        $("dashboards").replaceChildren(...people.map(dashboard));
        $("wifiNext").hidden = !people.some(p => p.kind === "done");
        $("addAnother").hidden = people.length >= max;
        show("finish");
    }
    $("editGroup").onclick = openPeople;
    $("addAnother").onclick = () => {
        openPeople();
        addPerson();
    };

    show("broker", true);
})();
