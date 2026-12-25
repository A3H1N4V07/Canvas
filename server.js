// Serves the app and relays live edits between people in the same room.
// Drawings are kept in memory only.
const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const Shapes = require("./shapes.js");

const PORT = Number(process.env.PORT) || 3000;
const MAX_ROOMS = 200;
const MAX_PEOPLE = 20;
const MAX_ROOM_SIZE = 40e6;
const EMPTY_ROOM_LIFETIME = 60 * 60 * 1000;
const COLORS = ["#c2185b", "#0067b8", "#b34700", "#6a3fc4", "#00796b", "#a11d1d"];

const FILES = {
    "/": ["index.html", "text/html"],
    "/index.html": ["index.html", "text/html"],
    "/style1.css": ["style1.css", "text/css"],
    "/shapes.js": ["shapes.js", "text/javascript"],
    "/app.js": ["app.js", "text/javascript"],
    "/collab.js": ["collab.js", "text/javascript"],
};

const server = http.createServer((req, res) => {
    const file = FILES[req.url.split("?")[0]];
    if (!file) return res.writeHead(404).end("Not found");
    res.writeHead(200, { "Content-Type": `${file[1]}; charset=utf-8`, "Cache-Control": "no-cache" });
    fs.createReadStream(path.join(__dirname, file[0])).pipe(res);
});

const rooms = new Map(); // id -> { ents: Map, sizes: Map, size, people: Map, emptySince }

const wss = new WebSocketServer({ noServer: true, maxPayload: 12e6 });

server.on("upgrade", (req, socket, head) => {
    const reject = () => socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
    let url, origin;
    try {
        url = new URL(req.url, "http://localhost");
        origin = new URL(req.headers.origin).host;
    } catch {
        return reject();
    }
    const id = url.searchParams.get("room");
    if (url.pathname !== "/live" || origin !== req.headers.host || !/^[a-z0-9]{12,40}$/.test(id || "")) return reject();
    const room = rooms.get(id);
    if (room ? room.people.size >= MAX_PEOPLE : rooms.size >= MAX_ROOMS) return reject();
    wss.handleUpgrade(req, socket, head, (ws) => join(ws, id));
});

let nextPerson = 1;

function join(ws, roomId) {
    let room = rooms.get(roomId);
    if (!room) rooms.set(roomId, (room = { ents: new Map(), sizes: new Map(), size: 0, people: new Map() }));
    const n = nextPerson++;
    const me = { id: `p${n}`, name: `Guest ${n}`, color: COLORS[n % COLORS.length] };
    room.people.set(ws, me);

    const send = (to, message) => to.readyState === 1 && to.send(JSON.stringify(message));
    const others = (message) => room.people.forEach((_, to) => to !== ws && send(to, message));
    const announce = () => room.people.forEach((_, to) => send(to, { t: "people", list: [...room.people.values()] }));

    send(ws, { t: "init", you: me.id, ents: [...room.ents] });
    announce();

    ws.alive = true;
    ws.on("pong", () => (ws.alive = true));
    ws.on("error", () => {});
    ws.on("message", (raw) => {
        let m;
        try { m = JSON.parse(raw); } catch { return; }
        if (!m) return;
        if (m.t === "ops" && Array.isArray(m.ops)) {
            const ops = [];
            for (const op of m.ops) {
                if (!Array.isArray(op) || !Shapes.validId(op[0])) continue;
                const [id] = op, value = op[1] === null ? null : Shapes.clean(op[1]);
                if (op[1] !== null && !value) continue;
                const size = value ? JSON.stringify(value).length : 0;
                const total = room.size - (room.sizes.get(id) || 0) + size;
                if (total > MAX_ROOM_SIZE) { send(ws, { t: "full" }); break; }
                room.size = total;
                if (value) { room.ents.set(id, value); room.sizes.set(id, size); }
                else { room.ents.delete(id); room.sizes.delete(id); }
                ops.push([id, value]);
            }
            if (ops.length) others({ t: "ops", ops });
        } else if (m.t === "live") {
            const shape = m.live && Shapes.validId(m.live.id) && Shapes.clean(m.live.shape);
            others({ t: "live", from: me.id, live: shape ? { id: m.live.id, shape } : null });
        } else if (m.t === "cursor" && Number.isFinite(m.x) && Number.isFinite(m.y)) {
            others({ t: "cursor", from: me.id, x: m.x, y: m.y });
        }
    });
    ws.on("close", () => {
        room.people.delete(ws);
        room.emptySince = Date.now();
        announce();
    });
}

setInterval(() => {
    for (const ws of wss.clients) {
        if (!ws.alive) { ws.terminate(); continue; }
        ws.alive = false;
        ws.ping();
    }
    for (const [id, room] of rooms) {
        if (!room.people.size && Date.now() - room.emptySince > EMPTY_ROOM_LIFETIME) rooms.delete(id);
    }
}, 30000).unref();

server.listen(PORT, () => console.log(`Canvas is running at http://localhost:${PORT}`));
