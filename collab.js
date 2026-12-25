// Live drawing. Everyone with the same ?room= link edits one drawing through server.js.
(() => {
    const $ = (s) => document.querySelector(s);
    const dialog = $("#share");
    let room = new URLSearchParams(location.search).get("room");
    if (!/^[a-z0-9]{12,40}$/.test(room || "")) room = null;

    let socket = null;
    let online = false;
    let joined = false;
    let retry = 1000;
    let me = null;
    let people = [];
    const unsent = new Map(); // edits made while disconnected

    const send = (message) => online && socket.send(JSON.stringify(message));

    // Large first uploads go in pieces, so no single message is too big.
    function sendOps(ops) {
        let batch = [], size = 0;
        for (const op of ops) {
            const length = JSON.stringify(op).length;
            if (size + length > 4e6 && batch.length) { send({ t: "ops", ops: batch }); batch = []; size = 0; }
            batch.push(op);
            size += length;
        }
        if (batch.length) send({ t: "ops", ops: batch });
    }

    // Drops anything malformed. A null value means "deleted" and is kept.
    const cleanEntries = (list) => list.flatMap((e) => {
        if (!Array.isArray(e) || !Shapes.validId(e[0])) return [];
        const value = e[1] === null ? null : Shapes.clean(e[1]);
        return value || e[1] === null ? [[e[0], value]] : [];
    });

    function connect() {
        const url = new URL("live", location.href);
        url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
        url.search = `?room=${room}`;
        socket = new WebSocket(url);
        socket.onmessage = (e) => receive(JSON.parse(e.data));
        socket.onclose = () => {
            online = false;
            people = [];
            Editor.peerLive.clear();
            Editor.peerCursors.clear();
            Editor.requestDraw();
            show();
            setTimeout(connect, retry);
            retry = Math.min(retry * 2, 15000);
        };
    }

    function receive(m) {
        if (m.t === "init") {
            online = true;
            retry = 1000;
            me = m.you;
            if (m.ents.length) {
                Editor.replaceAll(cleanEntries(m.ents));
                if (!joined) Editor.forgetHistory();
                const ops = [...unsent];
                if (ops.length) { Editor.applyRemote(ops); sendOps(ops); }
            } else {
                sendOps(Editor.entries()); // first one here: bring the current drawing
            }
            unsent.clear();
            joined = true;
            show();
        } else if (m.t === "ops") {
            const ops = cleanEntries(m.ops);
            for (const [id] of ops) for (const [from, l] of Editor.peerLive) if (l.id === id) Editor.peerLive.delete(from);
            Editor.applyRemote(ops);
        } else if (m.t === "people") {
            people = m.list;
            const here = new Set(people.map((p) => p.id));
            for (const map of [Editor.peerLive, Editor.peerCursors]) {
                for (const id of map.keys()) if (!here.has(id)) map.delete(id);
            }
            Editor.requestDraw();
            show();
        } else if (m.t === "live") {
            const shape = m.live && Shapes.clean(m.live.shape);
            shape ? Editor.peerLive.set(m.from, { id: m.live.id, shape }) : Editor.peerLive.delete(m.from);
            Editor.requestDraw();
        } else if (m.t === "cursor") {
            const p = people.find((q) => q.id === m.from);
            if (p) Editor.peerCursors.set(m.from, { x: m.x, y: m.y, name: p.name, color: p.color });
            Editor.requestDraw();
        } else if (m.t === "full") {
            Editor.toast("This shared drawing is full. Your last change was not shared.");
        }
    }

    Editor.on("commit", (ops) => {
        if (!room) return;
        if (online) sendOps(ops);
        else ops.forEach(([id, v]) => unsent.set(id, v));
    });
    Editor.on("live", (live) => send({ t: "live", live }));
    let lastCursor = 0;
    Editor.on("cursor", ([x, y]) => {
        if (Date.now() - lastCursor < 50) return;
        lastCursor = Date.now();
        send({ t: "cursor", x, y });
    });

    // Without server.js (for example when index.html is opened as a file) sharing cannot work.
    async function hasServer() {
        if (!location.protocol.startsWith("http")) return false;
        try {
            const url = new URL("live", location.href);
            url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
            url.search = `?room=${newRoom()}`;
            return await new Promise((resolve) => {
                const test = new WebSocket(url);
                test.onopen = () => { test.close(); resolve(true); };
                test.onerror = () => resolve(false);
            });
        } catch {
            return false;
        }
    }
    const newRoom = () =>
        Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => b.toString(36).padStart(2, "0")).join("");

    function show() {
        $("#shareCount").textContent = room ? (online ? `${people.length} here` : "Offline") : "Share";
        $("#shareButton").setAttribute("aria-pressed", !!room);
        $("#shareLink").value = room ? location.href : "";
        $("#sharePeople").textContent = online
            ? people.map((p) => (p.id === me ? `${p.name} (you)` : p.name)).join(", ")
            : "Reconnecting. You can keep drawing, and your changes will be sent.";
    }

    $("#shareButton").addEventListener("click", async () => {
        if (!room) {
            const ready = await hasServer();
            $("#shareReady").hidden = !ready;
            $("#shareMissing").hidden = ready;
            if (ready) {
                room = newRoom();
                history.replaceState(null, "", `?room=${room}`);
                Editor.useStorage(`canvas-room-${room}`);
                connect();
                show();
            }
        }
        dialog.showModal();
    });
    $("#copyLink").addEventListener("click", async () => {
        const input = $("#shareLink");
        input.select();
        try {
            await navigator.clipboard.writeText(input.value);
            $("#copyLink").textContent = "Copied";
            setTimeout(() => ($("#copyLink").textContent = "Copy"), 1500);
        } catch { /* the link is selected, ready to copy by hand */ }
    });

    if (room) {
        const key = `canvas-room-${room}`;
        const saved = Editor.load(key);
        Editor.useStorage(key);
        Editor.replaceAll(saved || []);
        connect();
        show();
    }
})();
