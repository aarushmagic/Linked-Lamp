// Each person has one dashboard ID, even when two physical lamps report status.
const LampGroup = (() => {
    const ids = ["A", "B", "C", "D", "E"];

    function endpoint(value, fallbackPort) {
        const address = value.trim().replace(/^(?:mqtts?|wss?|https?):\/\//i, "");
        const match = /^([^:/?#@\s]+)(?::(\d+))?(?:\/mqtt)?\/?$/i.exec(address);
        const port = Number(match?.[2] ?? fallbackPort);
        if (!match || !Number.isInteger(port) || port < 1 || port > 65535) {
            throw new Error("Enter a hostname and a valid port between 1 and 65535.");
        }
        return { host: match[1], port };
    }

    function dashboardId(connection, id) {
        const { wsServer, mqttUser, mqttPass, delimiter } = connection;
        const data = { s: wsServer, u: mqttUser, p: mqttPass, id };
        if (delimiter !== "/") data.d = delimiter;
        const bytes = new TextEncoder().encode(JSON.stringify(data));
        return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    }

    function inventory({ mqttUser, delimiter }) {
        const feeds = delimiter === "_";
        const prefix = mqttUser + (feeds ? "/f/ll_" : "/linkedlamp/");
        const filters = feeds ? [mqttUser + "/f/+"] : [prefix + "+/status", prefix + "+/settings"];
        const legacyFilters = feeds ? [] : ["linkedlamp/+/status", "linkedlamp/+/settings"];
        const records = new Map();

        function receive(topic, payload) {
            const scoped = topic.startsWith(prefix);
            if (!scoped && (feeds || !topic.startsWith("linkedlamp/"))) return;
            const tail = topic.slice(scoped ? prefix.length : "linkedlamp/".length);
            const match = (feeds ? /^([A-E]2?)_(settings|status)$/ : /^([A-E]2?)\/(settings|status)$/).exec(tail);
            if (!match || (!scoped && match[1][0] > "B")) return;
            const [, lamp, type] = match;
            if (type === "settings" && lamp.length !== 1) return;
            const key = lamp + type;
            // A pre-upgrade retained document can arrive after its replacement.
            if (!scoped && records.get(key)?.scoped) return;
            const value = payload.toString();
            if (!value) return records.delete(key);
            if (type === "status") {
                if (!/^(ONLINE|OFFLINE)(:|$)/.test(value)) return;
                const legacy = feeds ? !/:(?:[2-9]|[1-9]\d+)\./.test(value) : !scoped;
                const hwType = /^ONLINE:(pcb|neopixel)(?:$|:)/.exec(value)?.[1];
                records.set(key, { scoped, legacy, hwType });
            } else {
                let data;
                try { data = JSON.parse(value); } catch { return; }
                if (!data || typeof data !== "object" || Array.isArray(data)) return;
                const name = typeof data.ownerName === "string" ? data.ownerName.trim() : "";
                const legacy = feeds ? !/^(?:[2-9]|[1-9]\d+)\./.test(data.fwVersion) : !scoped;
                records.set(key, { scoped, name, legacy, hwType: data.hwType });
            }
        }

        function people() {
            const result = [];
            for (const id of ids) {
                const primary = records.get(id + "status");
                const second = records.get(id + "2status");
                const settings = records.get(id + "settings");
                if (!primary && !second && !settings) continue;
                result.push({
                    id, kind: "found", name: settings?.name || "", second: !!second,
                    legacy: !!((primary ?? settings)?.legacy || second?.legacy),
                    hwType: (primary?.hwType || settings?.hwType) === "neopixel" ? "neopixel" : "pcb"
                });
            }
            return result;
        }
        return { filters, legacyFilters, receive, people };
    }

    // A single short-lived read-only connection. Wait for retained messages
    // after SUBACK, including names arriving later than the status packets.
    function discover(connection, mqtt) {
        const scan = inventory(connection);
        return new Promise(resolve => {
            let client, quiet, finished = false;
            const timeout = setTimeout(() => finish("The broker did not respond in time."), 7000);
            function finish(error = "", partial = false) {
                if (finished) return;
                finished = true;
                clearTimeout(timeout);
                clearTimeout(quiet);
                // Let MQTT.js send DISCONNECT and close its browser WebSocket.
                // Destroying only its stream can leave the socket open.
                if (client) {
                    if (!client.connected) client.stream?.socket?.close();
                    client.end(!client.connected);
                }
                resolve({ people: scan.people(), error, partial });
            }
            function individualFeeds() {
                const prefix = connection.mqttUser + "/f/ll_";
                // Keep the scan on one short-lived connection. Read statuses
                // first and release those subscriptions before reading names.
                const statuses = ids.flatMap(id => [prefix + id + "_status", prefix + id + "2_status"]);
                const settings = ids.map(id => prefix + id + "_settings");
                let allowed = 0;
                function read(topics, next) {
                    client.subscribe(topics, (err, grants) => {
                        if (finished) return;
                        if (!err) allowed += grants?.filter(g => g.qos < 128).length || 0;
                        quiet = setTimeout(next, 1200);
                    });
                }
                read(statuses, () => {
                    client.unsubscribe(statuses);
                    read(settings, () => finish(allowed ? "" : "Couldn’t read individual lamp feeds. Check permissions.",
                        allowed !== statuses.length + settings.length));
                });
            }
            try {
                client = mqtt.connect("wss://" + connection.wsServer + "/mqtt", {
                    username: connection.mqttUser, password: connection.mqttPass,
                    clean: true, reconnectPeriod: 0, connectTimeout: 5000
                });
                client.on("error", err => finish(err.message || "Connection failed."));
                client.on("close", () => finish("The broker closed the connection."));
                client.on("message", scan.receive);
                client.on("connect", () => {
                    if (finished) return;
                    const filters = [...scan.filters, ...scan.legacyFilters];
                    client.subscribe(filters, (err, grants) => {
                        if (finished) return;
                        const allowed = filter => grants?.some(g => g.topic === filter && g.qos < 128);
                        const denied = err || !scan.filters.every(allowed);
                        if (denied && connection.delimiter === "_") return individualFeeds();
                        const partial = !scan.legacyFilters.every(allowed);
                        const access = connection.delimiter === "_" ? "<username>/f/+" : "<username>/linkedlamp/#";
                        quiet = setTimeout(() => finish(denied ?
                            "Connected, but couldn’t read the lamp topics. Check permissions for " + access + "." : "", partial), 1500);
                    });
                });
            } catch {
                finish("Couldn’t start the broker check. Check your connection and reload the page.");
            }
        });
    }

    function addPerson(people) {
        const id = ids.find(letter => !people.some(person => person.id === letter));
        if (!id) return;
        people.push({ id, kind: "new", name: "", hwType: "pcb" });
        people.sort((a, b) => a.id.localeCompare(b.id));
        return id;
    }

    function roster(found, previous = []) {
        // Keep this session’s completed lamps even before their first Wi-Fi setup.
        const people = previous.map(person => ({ ...person }));
        for (const person of found) {
            const index = people.findIndex(p => p.id === person.id);
            if (index < 0) people.push(person);
            else if (people[index].kind !== "done") people[index] = person;
        }
        while (people.length < 2) addPerson(people);
        return people.sort((a, b) => a.id.localeCompare(b.id));
    }

    function queue(people) {
        return people.filter(person => person.kind === "new" || person.selected);
    }

    return { ids, endpoint, dashboardId, inventory, discover, addPerson, roster, queue };
})();
