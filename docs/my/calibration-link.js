// One outstanding command. Receiving the matching lamp reply (rather than
// the broker's echo of our own publish) allows the wizard to advance.
const transient = { qos: 0, retain: false };
const noReply = "No reply from the lamp. Check that it’s online, has firmware 1.0.8-beta.1 or later, and can use the calibration topic.";

export class CalibrationLink {
    constructor(client, topic, lamp) {
        this.client = client;
        this.topic = topic;
        this.address = lamp + crypto.getRandomValues(new Uint32Array(1))[0].toString(16).padStart(8, "0").slice(-6);
        this.sequence = 0;
        this.receive = (channel, data, packet) => {
            const msg = data.toString();
            if (channel !== topic || packet?.retain || !this.pending ||
                msg.length !== 11 || msg.slice(0, 10) !== "!" + this.pending.id) return;
            const status = msg[10];
            if (status === "0" || status === "1") this.pending.done(null, status === "1");
            else if (status === "B") this.pending.done("This lamp is busy. End any shared session or other calibration and try again.");
            else if (status === "L") this.pending.done("The preview expired. Try again to restore it.");
            else this.pending.done("The lamp couldn’t apply that change. Try again.");
        };
        this.disconnected = () => {
            this.ready = false;
            this.pending?.done("Connection lost. Reconnect and try again.");
        };
        client.on("message", this.receive);
        client.on("close", this.disconnected);
    }

    nextId() {
        return this.address + ((this.sequence++) & 255).toString(16).padStart(2, "0");
    }

    send(op, body = "") {
        return new Promise((resolve, reject) => {
            if (!this.client.connected || this.closed) return reject(new Error("Waiting for a connection. Try again when online."));
            if (this.pending) return reject(new Error("Waiting for the lamp."));
            const id = this.nextId();
            const timer = setTimeout(() => done(noReply), 7000);
            const done = (error, saved) => {
                if (this.pending?.id !== id) return;
                clearTimeout(timer);
                this.pending = null;
                if (error) reject(new Error(error));
                else {
                    if ("SDX".includes(op)) this.testing = false;
                    resolve(saved);
                }
            };
            this.pending = { id, done, op };
            const publish = () => {
                if (this.pending?.id !== id || !this.client.connected) return;
                if (op === "T") this.testing = true;
                this.client.publish(this.topic, op + id + body, transient, err => {
                    if (err) done("Couldn’t reach your lamp. Try again.");
                });
            };
            if (this.ready) publish();
            else this.client.subscribe(this.topic, { qos: 0 }, (err, granted) => {
                if (this.pending?.id !== id) return;
                if (err || !granted?.length || granted[0].qos >= 128)
                    return done("Allow this app to read and write the lamp’s calibration topic on your MQTT broker.");
                this.ready = true;
                publish();
            });
        });
    }

    close() {
        this.closed = true;
        this.pending?.done("Calibration closed.");
        this.client.removeListener("message", this.receive);
        this.client.removeListener("close", this.disconnected);
        if (!this.client.connected) return;
        if (this.testing) this.client.publish(this.topic, "X" + this.nextId(), transient);
        this.client.unsubscribe(this.topic);
    }
}
