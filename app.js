// The editor. A drawing is a map of id -> shape or layer. Every edit goes through
// commit(), which handles undo, autosave and live sharing in one place.
const Editor = (() => {
    const PAGE = { w: 1600, h: 1000 };
    const MAX_HISTORY = 100;
    const MAX_IMAGE = 1400;
    const BACKDROP = "#ffffff";
    const ACCENT = "#3a86c8";
    const HANDLE = 5;

    const $ = (s) => document.querySelector(s);
    const stage = $("#stage");
    const canvas = $("#canvas");
    const ctx = canvas.getContext("2d");
    const textEditor = $("#textEditor");

    // ---------------------------------------------------------------- state
    let ents = new Map();
    let undoStack = [];
    let redoStack = [];
    let tool = "pencil";
    let previousTool = "pencil";
    let selectedId = null;
    let activeLayer = "layer-1";
    let storageKey = "canvas-doc";
    let showGrid = false;
    let spaceHeld = false;
    const style = { color: "#1b1e24", width: 5, opacity: 1, fill: false };
    const view = { x: 0, y: 0, z: 1, fitted: true };

    let live = null; // the shape being drawn, moved or resized: { id, shape }
    let liveErase = null;
    const peerLive = new Map();
    const peerCursors = new Map();
    let pointerAt = null;

    const listeners = { commit: [], live: [], cursor: [] };
    const emit = (name, value) => listeners[name].forEach((fn) => fn(value));

    const newId = () =>
        Array.from(crypto.getRandomValues(new Uint8Array(9)), (b) => b.toString(36).padStart(2, "0")).join("");

    const byZ = ([ia, a], [ib, b]) => a.z - b.z || (ia < ib ? -1 : 1);
    const layers = () => [...ents].filter(([, e]) => e.kind === "layer").sort(byZ);
    const shapes = (layer) =>
        [...ents].filter(([, e]) => e.kind === "shape" && (!layer || e.layer === layer)).sort(byZ);
    const topZ = (list) => list.reduce((m, [, e]) => Math.max(m, e.z), 0) + 1;
    const selected = () => ents.get(selectedId);

    const blankDrawing = () => new Map([["layer-1", { kind: "layer", z: 1, name: "Layer 1", visible: true }]]);

    // ---------------------------------------------------------------- edits
    function apply(ops) {
        for (const [id, value] of ops) value ? ents.set(id, value) : ents.delete(id);
        if (!layers().length) ents.set("layer-1", blankDrawing().get("layer-1"));
        if (!ents.has(activeLayer)) activeLayer = layers().at(-1)[0];
        if (!selected()) selectedId = null;
        dirtyLayers();
        scheduleSave();
        refreshPanel();
    }

    // ops is a list of [id, new value or null]. Edits sharing a key within a second undo together.
    function commit(ops, key) {
        if (!ops.length) return;
        const before = ops.map(([id]) => [id, ents.get(id) || null]);
        const last = undoStack.at(-1);
        if (key && last?.key === key && Date.now() - last.time < 1000) {
            last.after = ops;
            last.time = Date.now();
        } else {
            undoStack.push({ before, after: ops, key, time: Date.now() });
            if (undoStack.length > MAX_HISTORY) undoStack.shift();
        }
        redoStack = [];
        apply(ops);
        emit("commit", ops);
    }

    function step(from, to, side) {
        cancelGesture();
        const entry = from.pop();
        if (!entry) return;
        entry.key = null;
        to.push(entry);
        apply(entry[side]);
        emit("commit", entry[side]);
    }
    const undo = () => step(undoStack, redoStack, "before");
    const redo = () => step(redoStack, undoStack, "after");

    function addShape(shape, id = newId()) {
        commit([[id, { kind: "shape", layer: activeLayer, z: topZ(shapes()), ...shape }]]);
        return id;
    }

    // ---------------------------------------------------------------- saving in this browser
    let saveTimer;
    let saveFailed = false;
    function scheduleSave() {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(save, 400);
    }
    function save() {
        clearTimeout(saveTimer);
        saveTimer = null;
        try {
            localStorage.setItem(storageKey, JSON.stringify([...ents]));
            saveFailed = false;
        } catch {
            if (!saveFailed) toast("This drawing is too big to autosave. Use Save to keep a copy.");
            saveFailed = true;
        }
    }
    function parseDrawing(list) {
        const result = new Map();
        if (Array.isArray(list)) {
            for (const item of list) {
                const value = Array.isArray(item) && Shapes.validId(item[0]) && Shapes.clean(item[1]);
                if (value) result.set(item[0], value);
            }
        }
        return [...result.values()].some((e) => e.kind === "layer") ? result : null;
    }
    function load(key) {
        try {
            return parseDrawing(JSON.parse(localStorage.getItem(key)));
        } catch {
            return null;
        }
    }
    const pref = (name, value) => {
        try {
            if (value === undefined) return localStorage.getItem(name);
            localStorage.setItem(name, value);
        } catch { /* storage is optional */ }
        return null;
    };

    // ---------------------------------------------------------------- rendering
    const images = new Map();
    function getImage(src) {
        let entry = images.get(src);
        if (!entry) {
            const img = new Image();
            entry = { img, ready: false };
            images.set(src, entry);
            img.onload = () => { entry.ready = true; dirtyLayers(); };
            img.src = src;
        }
        return entry.ready ? entry.img : null;
    }
    const waitForImages = () => Promise.all([...ents.values()].filter((e) => e.src).map((e) => {
        getImage(e.src);
        return images.get(e.src).img.decode().catch(() => {});
    }));

    // Each layer is kept as a picture, so drawing only repaints what changed.
    const cache = new Map();
    const scratch = document.createElement("canvas").getContext("2d");
    let frame = 0;
    const dpr = () => Math.min(window.devicePixelRatio || 1, 2);
    function requestDraw() { frame ||= requestAnimationFrame(render); }
    function dirtyLayers() { cache.forEach((c) => (c.dirty = true)); requestDraw(); }

    function setView(target) {
        const k = dpr();
        target.setTransform(view.z * k, 0, 0, view.z * k, view.x * k, view.y * k);
    }
    function wipe(target) {
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.clearRect(0, 0, target.canvas.width, target.canvas.height);
    }
    function fitTo(target) {
        if (target.canvas.width !== canvas.width || target.canvas.height !== canvas.height) {
            target.canvas.width = canvas.width;
            target.canvas.height = canvas.height;
            return true;
        }
        return false;
    }

    function render() {
        frame = 0;
        const scale = view.z * dpr();
        const moving = [...(live ? [live] : []), ...peerLive.values()];
        wipe(ctx);
        setView(ctx);
        ctx.save();
        ctx.shadowColor = isDark() ? "rgba(0,0,0,.5)" : "rgba(30,45,65,.22)";
        ctx.shadowBlur = 20 * dpr();
        ctx.shadowOffsetY = 5 * dpr();
        ctx.fillStyle = BACKDROP;
        ctx.fillRect(0, 0, PAGE.w, PAGE.h);
        ctx.restore();
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, PAGE.w, PAGE.h);
        ctx.clip();
        if (showGrid) drawGrid();

        const list = layers();
        for (const id of cache.keys()) if (!ents.has(id)) cache.delete(id);
        for (const [id, layer] of list) {
            if (!layer.visible) continue;
            const mine = moving.filter((m) => m.shape.layer === id);
            const replaced = mine.filter((m) => ents.has(m.id));
            const erasing = liveErase && id === activeLayer;
            let source;
            if (replaced.length) {
                fitTo(scratch); wipe(scratch); setView(scratch);
                const swap = new Map(replaced.map((m) => [m.id, m.shape]));
                for (const [sid, s] of shapes(id)) Shapes.draw(scratch, swap.get(sid) || s, scale, getImage);
                source = scratch;
            } else {
                source = cachedLayer(id, scale);
                if (mine.length || erasing) {
                    fitTo(scratch); wipe(scratch);
                    scratch.drawImage(source.canvas, 0, 0);
                    source = scratch;
                }
            }
            if (source === scratch) {
                setView(scratch);
                mine.filter((m) => !ents.has(m.id)).forEach((m) => Shapes.draw(scratch, m.shape, scale, getImage));
                if (erasing) Shapes.eraseMark(scratch, liveErase);
            }
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            ctx.drawImage(source.canvas, 0, 0);
            ctx.restore();
        }
        ctx.restore();
        drawOverlay();
    }

    function cachedLayer(id, scale) {
        let c = cache.get(id);
        if (!c) cache.set(id, (c = document.createElement("canvas").getContext("2d")));
        if (fitTo(c) || c.dirty !== false) {
            wipe(c);
            setView(c);
            for (const [, s] of shapes(id)) Shapes.draw(c, s, scale, getImage);
            c.dirty = false;
        }
        return c;
    }

    function drawGrid() {
        const gap = 40;
        ctx.beginPath();
        for (let x = gap; x < PAGE.w; x += gap) { ctx.moveTo(x, 0); ctx.lineTo(x, PAGE.h); }
        for (let y = gap; y < PAGE.h; y += gap) { ctx.moveTo(0, y); ctx.lineTo(PAGE.w, y); }
        ctx.strokeStyle = "rgba(40,60,90,.12)";
        ctx.lineWidth = 1 / view.z;
        ctx.stroke();
    }

    function drawOverlay() {
        const k = dpr();
        ctx.setTransform(k, 0, 0, k, 0, 0);
        const shape = selectedShape();
        if (shape && tool === "select") {
            ctx.strokeStyle = ACCENT;
            ctx.lineWidth = 1.5;
            if (!Shapes.LINES.includes(shape.type)) {
                const b = Shapes.bounds(shape), [x, y] = toScreen([b.x, b.y]);
                ctx.strokeRect(x, y, b.w * view.z, b.h * view.z);
            }
            ctx.fillStyle = "#fff";
            for (const h of handles(shape)) {
                ctx.beginPath();
                ctx.arc(...toScreen(h.at), HANDLE, 0, 2 * Math.PI);
                ctx.fill();
                ctx.stroke();
            }
        }
        if (pointerAt && ["pencil", "brush", "eraser"].includes(tool) && !spaceHeld) {
            const r = Math.max(1.5, (style.width * view.z) / 2);
            for (const [color, extra] of [["#fff", 1], ["#06282b", 0]]) {
                ctx.beginPath();
                ctx.arc(...toScreen(pointerAt), r + extra, 0, 2 * Math.PI);
                ctx.strokeStyle = color;
                ctx.lineWidth = 1;
                ctx.stroke();
            }
        }
        for (const p of peerCursors.values()) {
            const [x, y] = toScreen([p.x, p.y]);
            ctx.fillStyle = p.color;
            ctx.beginPath();
            ctx.moveTo(x, y); ctx.lineTo(x + 5, y + 16); ctx.lineTo(x + 8, y + 9); ctx.lineTo(x + 15, y + 7);
            ctx.closePath();
            ctx.fill();
            ctx.font = "600 13px system-ui, sans-serif";
            ctx.textBaseline = "middle";
            const w = ctx.measureText(p.name).width;
            ctx.fillRect(x + 12, y + 14, w + 12, 22);
            ctx.fillStyle = "#fff";
            ctx.fillText(p.name, x + 18, y + 25);
        }
    }

    // The page alone, for saving, filling and picking colors.
    function renderPage(scale = 1) {
        const out = document.createElement("canvas").getContext("2d", { willReadFrequently: scale === 1 });
        out.canvas.width = PAGE.w * scale;
        out.canvas.height = PAGE.h * scale;
        out.fillStyle = BACKDROP;
        out.fillRect(0, 0, out.canvas.width, out.canvas.height);
        out.scale(scale, scale);
        for (const [id, layer] of layers()) {
            if (layer.visible) for (const [, s] of shapes(id)) Shapes.draw(out, s, scale, getImage);
        }
        return out;
    }

    // ---------------------------------------------------------------- view
    const toScreen = ([x, y]) => [x * view.z + view.x, y * view.z + view.y];
    const toPage = ([x, y]) => [(x - view.x) / view.z, (y - view.y) / view.z];
    const local = (e) => {
        const r = canvas.getBoundingClientRect();
        return [e.clientX - r.left, e.clientY - r.top];
    };
    function viewChanged() {
        $("#zoomLevel").textContent = `${Math.round(view.z * 100)}%`;
        if (editing) placeTextEditor();
        dirtyLayers();
    }
    function fit() {
        const pad = Math.min(24, stage.clientWidth * 0.03);
        view.z = Math.max(0.05, Math.min((stage.clientWidth - pad * 2) / PAGE.w, (stage.clientHeight - pad * 2) / PAGE.h));
        view.x = (stage.clientWidth - PAGE.w * view.z) / 2;
        view.y = (stage.clientHeight - PAGE.h * view.z) / 2;
        view.fitted = true;
        viewChanged();
    }
    function zoomAt([sx, sy], factor) {
        const z = Math.min(8, Math.max(0.1, view.z * factor));
        view.x = sx - ((sx - view.x) * z) / view.z;
        view.y = sy - ((sy - view.y) * z) / view.z;
        view.z = z;
        view.fitted = false;
        viewChanged();
    }
    const zoomCenter = (factor) => zoomAt([stage.clientWidth / 2, stage.clientHeight / 2], factor);
    function pan(dx, dy) {
        view.x += dx;
        view.y += dy;
        view.fitted = false;
        viewChanged();
    }
    let stageSize = [0, 0];
    new ResizeObserver(() => {
        const { clientWidth: w, clientHeight: h } = stage;
        canvas.width = Math.max(1, Math.round(w * dpr()));
        canvas.height = Math.max(1, Math.round(h * dpr()));
        if (view.fitted) fit();
        else pan((w - stageSize[0]) / 2, (h - stageSize[1]) / 2);
        stageSize = [w, h];
        render();
    }).observe(stage);

    // ---------------------------------------------------------------- selecting
    const selectedShape = () => (live && live.id === selectedId ? live.shape : selected());

    function handles(shape) {
        if (Shapes.LINES.includes(shape.type)) return shape.pts.map((at, point) => ({ at, point }));
        const { x, y, w, h } = Shapes.bounds(shape);
        const corners = shape.type === "text" || shape.type === "image";
        const spots = [[0, 0], [1, 0], [1, 1], [0, 1], ...(corners ? [] : [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]])];
        return spots.map(([fx, fy]) => ({ at: [x + w * fx, y + h * fy], fx, fy }));
    }

    const probe = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
    probe.canvas.width = probe.canvas.height = 13;

    // Finds the top shape under a point by looking at the pixels it really paints.
    function hit([x, y]) {
        const near = (b, pad) => x >= b.x - pad && x <= b.x + b.w + pad && y >= b.y - pad && y <= b.y + b.h + pad;
        const candidates = layers().filter(([, l]) => l.visible).flatMap(([id]) => shapes(id)).reverse();
        for (const [id, s] of candidates) {
            if (!near(Shapes.paintedBounds(s), 7 / view.z)) continue;
            wipe(probe);
            probe.setTransform(view.z, 0, 0, view.z, 6.5 - x * view.z, 6.5 - y * view.z);
            Shapes.draw(probe, s, view.z, getImage);
            if (probe.getImageData(0, 0, 13, 13).data.some((v, i) => i % 4 === 3 && v > 20)) return id;
        }
        // Clicking inside an outlined shape works too.
        return candidates.find(([, s]) => (Shapes.BOXES.includes(s.type) || s.type === "text") && near(Shapes.bounds(s), 0))?.[0] || null;
    }

    function select(id) {
        selectedId = id;
        const s = selected();
        if (s) {
            style.color = s.color;
            style.opacity = s.opacity;
            if (s.type !== "text" && s.type !== "image") style.width = Math.min(60, Math.max(1, Math.round(s.width)));
            if (s.fill !== undefined) style.fill = s.fill;
            activeLayer = s.layer;
        }
        refreshPanel();
        requestDraw();
    }

    function resizeBox(b, h, [x, y], keepRatio) {
        let x1 = b.x, y1 = b.y, x2 = b.x + b.w, y2 = b.y + b.h;
        const min = 4;
        if (h.fx === 0) x1 = Math.min(x, x2 - min);
        if (h.fx === 1) x2 = Math.max(x, x1 + min);
        if (h.fy === 0) y1 = Math.min(y, y2 - min);
        if (h.fy === 1) y2 = Math.max(y, y1 + min);
        if (keepRatio && h.fx !== 0.5 && h.fy !== 0.5 && b.w && b.h) {
            const k = Math.max((x2 - x1) / b.w, (y2 - y1) / b.h);
            if (h.fx === 0) x1 = x2 - b.w * k; else x2 = x1 + b.w * k;
            if (h.fy === 0) y1 = y2 - b.h * k; else y2 = y1 + b.h * k;
        }
        return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }

    function startSelect(e, p) {
        const current = selected();
        if (current) {
            const reach = (e.pointerType === "mouse" ? 9 : 18) / view.z;
            const handle = handles(current)
                .map((h) => ({ ...h, d: Math.hypot(h.at[0] - p[0], h.at[1] - p[1]) }))
                .filter((h) => h.d <= reach).sort((a, b) => a.d - b.d)[0];
            if (handle) return editShape(selectedId, (q, ev) => {
                if (handle.point !== undefined) {
                    return { ...current, pts: current.pts.map((pt, i) => (i === handle.point ? q : pt)) };
                }
                const from = Shapes.bounds(current);
                const ratio = ev.shiftKey || ["text", "image"].includes(current.type);
                return Shapes.resize(current, from, resizeBox(from, handle, q, ratio));
            });
        }
        const id = hit(p);
        select(id);
        if (!id) return null;
        const start = selected();
        return editShape(id, (q) => Shapes.translate(start, q[0] - p[0], q[1] - p[1]));
    }

    function editShape(id, change) {
        return {
            move(p, e) { setLive({ id, shape: change(p, e) }); },
            up() {
                const done = live;
                setLive(null);
                if (done && ents.has(id)) commit([[id, done.shape]]);
            },
        };
    }

    // ---------------------------------------------------------------- drawing
    let lastSent = 0;
    function setLive(value) {
        live = value;
        requestDraw();
        if (!value || Date.now() - lastSent > 50) {
            lastSent = Date.now();
            emit("live", value);
        }
    }

    const round = (p) => p.map((v) => Math.round(v * 10) / 10);
    const snapAngle = ([ax, ay], [bx, by]) => {
        const d = Math.hypot(bx - ax, by - ay);
        const a = (Math.round(Math.atan2(by - ay, bx - ax) / (Math.PI / 12)) * Math.PI) / 12;
        return [ax + d * Math.cos(a), ay + d * Math.sin(a)];
    };

    // Collects freehand points. Holding Shift draws one straight line.
    function collect(start, e0) {
        let pts = [round(start)];
        return (p, e) => {
            if (e.shiftKey) return (pts = [pts[0], round(snapAngle(pts[0], p))]);
            const events = e.getCoalescedEvents?.() || [];
            for (const ev of events.length ? events : [e]) {
                const q = round(toPage(local(ev))), last = pts.at(-1);
                if (Math.hypot(q[0] - last[0], q[1] - last[1]) * view.z >= 1.5) pts = [...pts, q];
            }
            return pts;
        };
    }

    const newShape = (type, extra) => ({
        kind: "shape", type, layer: activeLayer, z: topZ(shapes()),
        color: style.color, width: style.width, opacity: style.opacity, ...extra,
    });

    function startFreehand(e, p) {
        const id = newId(), add = collect(p);
        setLive({ id, shape: newShape(tool, { pts: [round(p)] }) });
        return {
            move(q, ev) { setLive({ id, shape: { ...live.shape, pts: add(q, ev) } }); },
            up() { finishShape(); },
        };
    }

    function startShape(e, p) {
        const id = newId(), type = tool;
        return {
            move(q, ev) {
                let extra;
                if (Shapes.LINES.includes(type)) {
                    const end = ev.shiftKey ? snapAngle(p, q) : q;
                    extra = { pts: [round(p), round(end)] };
                    if (type === "curve") {
                        const bend = [(p[0] + end[0]) / 2 + (end[1] - p[1]) / 2, (p[1] + end[1]) / 2 - (end[0] - p[0]) / 2];
                        extra.pts.splice(1, 0, round(bend));
                    }
                } else {
                    let w = Math.abs(q[0] - p[0]), h = Math.abs(q[1] - p[1]);
                    if (ev.shiftKey || type === "square" || type === "circle") {
                        const ratio = Shapes.ASPECT[type] || 1;
                        h = Math.max(h, w / ratio);
                        w = h * ratio;
                    }
                    const [x, y] = round([q[0] < p[0] ? p[0] - w : p[0], q[1] < p[1] ? p[1] - h : p[1]]);
                    [w, h] = round([w, h]);
                    extra = { x, y, w, h, fill: style.fill };
                }
                setLive({ id, shape: newShape(type, extra) });
            },
            up() {
                if (!live) return;
                const b = Shapes.bounds(live.shape);
                if (Math.max(b.w, b.h) * view.z < 3) return setLive(null); // a stray click
                finishShape();
                if (type === "curve") {
                    setTool("select");
                    select(id);
                    toast("Drag the middle dot to bend the curve");
                }
            },
        };
    }

    function finishShape() {
        const { id, shape } = live;
        live = null;
        commit([[id, shape]]);
        emit("live", null);
    }

    function startErase(e, p) {
        const add = collect(p);
        liveErase = { width: style.width * 2, pts: [round(p)] };
        requestDraw();
        return {
            move(q, ev) { liveErase = { ...liveErase, pts: add(q, ev) }; requestDraw(); },
            up() {
                const mark = liveErase;
                liveErase = null;
                commit(shapes(activeLayer).flatMap(([id, s]) => eraseFrom(id, s, mark)));
                requestDraw();
            },
        };
    }

    // The mark is stored on each shape it touches, so it follows the shape when moved.
    // Shapes with nothing left are removed.
    function eraseFrom(id, s, mark) {
        const b = Shapes.paintedBounds(s);
        const m = Shapes.paintedBounds({ type: "pencil", ...mark });
        if (m.x > b.x + b.w || b.x > m.x + m.w || m.y > b.y + b.h || b.y > m.y + m.h) return [];
        const k = Math.min(1, 500 / Math.max(b.w, b.h));
        const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
        c.canvas.width = Math.ceil(b.w * k);
        c.canvas.height = Math.ceil(b.h * k);
        c.setTransform(k, 0, 0, k, -b.x * k, -b.y * k);
        const alpha = () => {
            const { data } = c.getImageData(0, 0, c.canvas.width, c.canvas.height);
            let sum = 0, max = 0;
            for (let i = 3; i < data.length; i += 4) { sum += data[i]; max = Math.max(max, data[i]); }
            return { sum, max };
        };
        Shapes.draw(c, s, k, getImage);
        const before = alpha();
        Shapes.eraseMark(c, mark);
        const after = alpha();
        if (after.sum === before.sum) return [];
        if (after.max <= 8) return [[id, null]];
        return [[id, { ...s, erased: [...(s.erased || []), mark] }]];
    }

    const inPage = ([x, y]) => x >= 0 && y >= 0 && x < PAGE.w && y < PAGE.h;

    // Fills the area around a point, stored as a picture cut to that area.
    function fillAt(p) {
        if (!inPage(p)) return;
        const { w, h } = PAGE;
        const { data } = renderPage().getImageData(0, 0, w, h);
        const start = Math.floor(p[1]) * w + Math.floor(p[0]);
        const target = data.slice(start * 4, start * 4 + 3);
        const same = (i) =>
            Math.abs(data[i * 4] - target[0]) + Math.abs(data[i * 4 + 1] - target[1]) + Math.abs(data[i * 4 + 2] - target[2]) <= 96;
        const mask = new Uint8Array(w * h);
        const stack = [start];
        mask[start] = 1;
        let x1 = w, y1 = h, x2 = 0, y2 = 0;
        while (stack.length) {
            const i = stack.pop(), x = i % w, y = (i - x) / w;
            x1 = Math.min(x1, x); x2 = Math.max(x2, x);
            y1 = Math.min(y1, y); y2 = Math.max(y2, y);
            const visit = (j) => { if (!mask[j] && same(j)) { mask[j] = 1; stack.push(j); } };
            if (x > 0) visit(i - 1);
            if (x < w - 1) visit(i + 1);
            if (y > 0) visit(i - w);
            if (y < h - 1) visit(i + w);
        }
        // Grow by one pixel so no pale line is left along soft edges.
        x1 = Math.max(0, x1 - 1); y1 = Math.max(0, y1 - 1);
        x2 = Math.min(w - 1, x2 + 1); y2 = Math.min(h - 1, y2 + 1);
        const fw = x2 - x1 + 1, fh = y2 - y1 + 1;
        const c = document.createElement("canvas").getContext("2d");
        c.canvas.width = fw;
        c.canvas.height = fh;
        const out = c.createImageData(fw, fh);
        const rgb = [1, 3, 5].map((i) => parseInt(style.color.slice(i, i + 2), 16));
        for (let y = 0; y < fh; y++) {
            for (let x = 0; x < fw; x++) {
                const px = x + x1, py = y + y1, i = py * w + px;
                if (mask[i] || (px > 0 && mask[i - 1]) || (px < w - 1 && mask[i + 1]) || mask[i - w] || mask[i + w]) {
                    out.data.set([...rgb, 255], (y * fw + x) * 4);
                }
            }
        }
        c.putImageData(out, 0, 0);
        addShape(newShape("image", { x: x1, y: y1, w: fw, h: fh, src: c.canvas.toDataURL() }));
    }

    function pickColor(p) {
        if (!inPage(p)) return;
        const [r, g, b] = renderPage().getImageData(Math.floor(p[0]), Math.floor(p[1]), 1, 1).data;
        setStyle("color", `#${[r, g, b].map((v) => v.toString(16).padStart(2, "0")).join("")}`);
        setTool(previousTool);
    }

    // ---------------------------------------------------------------- text
    let editing = null;
    function openText(p, id = null) {
        const shape = id ? ents.get(id) : newShape("text", { x: p[0], y: p[1], text: "", size: 12 + style.width * 4 });
        editing = { id, shape };
        textEditor.value = shape.text;
        textEditor.hidden = false;
        placeTextEditor();
        setTimeout(() => textEditor.focus());
    }
    function placeTextEditor() {
        const { shape } = editing, [x, y] = toScreen([shape.x, shape.y]);
        const size = shape.size * view.z;
        const box = Shapes.bounds({ ...shape, text: textEditor.value || "Type here" });
        Object.assign(textEditor.style, {
            left: `${x}px`, top: `${y}px`, color: shape.color, font: `${size}px/${Shapes.LINE_HEIGHT} ${Shapes.FONT}`,
            width: `${box.w * view.z + size}px`, height: `${box.h * view.z + 4}px`,
        });
    }
    function closeText() {
        if (!editing) return;
        const { id, shape } = editing, text = textEditor.value.trimEnd();
        editing = null;
        textEditor.hidden = true;
        if (id && ents.has(id)) {
            if (text !== shape.text) commit([[id, text ? { ...ents.get(id), text } : null]]);
        } else if (!id && text) addShape({ ...shape, layer: activeLayer, text });
    }
    textEditor.addEventListener("input", placeTextEditor);
    textEditor.addEventListener("blur", closeText);
    textEditor.addEventListener("keydown", (e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) textEditor.blur();
    });

    // ---------------------------------------------------------------- pointer, touch and wheel
    const pointers = new Map();
    let gesture = null;
    let pinch = null;

    function cancelGesture() {
        gesture = null;
        liveErase = null;
        if (live) setLive(null);
        requestDraw();
    }

    function startPan(at) {
        let last = at;
        stage.classList.add("panning");
        return {
            screen: true,
            move(q) { pan(q[0] - last[0], q[1] - last[1]); last = q; },
            up() { stage.classList.remove("panning"); },
        };
    }

    canvas.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        if (editing) return textEditor.blur();
        document.activeElement?.blur?.();
        document.body.classList.remove("panel-open");
        const at = local(e), p = toPage(at);
        pointers.set(e.pointerId, at);
        canvas.setPointerCapture(e.pointerId);
        if (e.pointerType === "touch" && pointers.size === 2) {
            cancelGesture();
            pinch = [...pointers.values()];
            return;
        }
        if (gesture || pinch) return;
        if (e.button === 1 || spaceHeld || tool === "hand") gesture = startPan(at);
        else if (e.button !== 0) return;
        else if (tool === "select") gesture = startSelect(e, p);
        else if (tool === "eyedropper") pickColor(p);
        else if (!ents.get(activeLayer).visible) return toast("This layer is hidden. Show it to draw on it.");
        else if (tool === "bucket") waitForImages().then(() => fillAt(p));
        else if (tool === "text") openText(p);
        else if (tool === "eraser") gesture = startErase(e, p);
        else if (Shapes.FREEHAND.includes(tool)) gesture = startFreehand(e, p);
        else gesture = startShape(e, p);
        if (gesture) gesture.pointer = e.pointerId;
    });

    canvas.addEventListener("pointermove", (e) => {
        const at = local(e);
        pointerAt = e.pointerType === "touch" ? null : toPage(at);
        emit("cursor", toPage(at));
        requestDraw();
        if (pointers.has(e.pointerId)) pointers.set(e.pointerId, at);
        if (pinch && pointers.size >= 2) {
            const [a, b] = pinch, [c, d] = [...pointers.values()];
            const mid = (p, q) => [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
            const gap = (p, q) => Math.max(1, Math.hypot(p[0] - q[0], p[1] - q[1]));
            const from = mid(a, b), to = mid(c, d);
            pan(to[0] - from[0], to[1] - from[1]);
            zoomAt(to, gap(c, d) / gap(a, b));
            pinch = [c, d];
        } else if (gesture?.pointer === e.pointerId) {
            gesture.move(gesture.screen ? at : toPage(at), e);
        }
    });

    function release(e) {
        pointers.delete(e.pointerId);
        if (pinch) { if (!pointers.size) pinch = null; return; }
        if (gesture?.pointer !== e.pointerId) return;
        const g = gesture;
        gesture = null;
        if (e.type === "pointercancel" && !g.screen) cancelGesture();
        else g.up();
    }
    canvas.addEventListener("pointerup", release);
    canvas.addEventListener("pointercancel", release);
    canvas.addEventListener("pointerleave", () => { pointerAt = null; requestDraw(); });
    canvas.addEventListener("contextmenu", (e) => e.preventDefault());
    canvas.addEventListener("dblclick", (e) => {
        if (tool !== "select") return;
        const id = hit(toPage(local(e)));
        if (id && ents.get(id).type === "text") openText(null, id);
    });
    canvas.addEventListener("wheel", (e) => {
        e.preventDefault();
        const unit = e.deltaMode === 1 ? 20 : 1;
        if (e.ctrlKey || e.metaKey) zoomAt(local(e), Math.exp(-e.deltaY * unit * 0.004));
        else if (e.shiftKey && !e.deltaX) pan(-e.deltaY * unit, 0);
        else pan(-e.deltaX * unit, -e.deltaY * unit);
    }, { passive: false });

    // ---------------------------------------------------------------- pictures
    async function addImage(file) {
        if (!file?.type.startsWith("image/")) return toast("That file is not a picture.");
        const url = URL.createObjectURL(file);
        try {
            const img = new Image();
            img.src = url;
            await img.decode();
            const iw = img.naturalWidth || 400, ih = img.naturalHeight || 400;
            const k = Math.min(1, MAX_IMAGE / Math.max(iw, ih));
            const c = document.createElement("canvas");
            c.width = Math.max(1, Math.round(iw * k));
            c.height = Math.max(1, Math.round(ih * k));
            c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
            const src = file.type === "image/jpeg" ? c.toDataURL("image/jpeg", 0.85) : c.toDataURL();
            const s = Math.min(1, (PAGE.w * 0.6) / c.width, (PAGE.h * 0.6) / c.height);
            const w = c.width * s, h = c.height * s;
            setTool("select");
            select(addShape(newShape("image", { x: (PAGE.w - w) / 2, y: (PAGE.h - h) / 2, w, h, src, opacity: 1 })));
        } catch {
            toast("That picture could not be opened.");
        } finally {
            URL.revokeObjectURL(url);
        }
    }
    $("#imageInput").addEventListener("change", (e) => {
        if (e.target.files[0]) addImage(e.target.files[0]);
        e.target.value = "";
    });
    stage.addEventListener("dragover", (e) => e.preventDefault());
    stage.addEventListener("drop", (e) => {
        e.preventDefault();
        if (e.dataTransfer.files[0]) addImage(e.dataTransfer.files[0]);
    });
    window.addEventListener("paste", (e) => {
        const file = [...e.clipboardData.files].find((f) => f.type.startsWith("image/"));
        if (file) addImage(file);
    });

    async function saveImage() {
        await waitForImages();
        renderPage(2).canvas.toBlob((blob) => {
            const link = document.createElement("a");
            link.download = `drawing-${Date.now()}.png`;
            link.href = URL.createObjectURL(blob);
            document.body.append(link);
            link.click();
            link.remove();
            setTimeout(() => URL.revokeObjectURL(link.href), 10000);
        });
    }

    // ---------------------------------------------------------------- actions
    const actions = {
        undo, redo, fit, saveImage,
        zoomIn: () => zoomCenter(1.25),
        zoomOut: () => zoomCenter(0.8),
        clear() {
            const ops = shapes().map(([id]) => [id, null]);
            if (!ops.length) return;
            commit(ops);
            toast("Canvas cleared. Undo brings it back.");
        },
        grid() { showGrid = !showGrid; pref("canvas-grid", showGrid ? "1" : ""); refreshPanel(); requestDraw(); },
        theme() {
            const root = document.documentElement;
            root.dataset.theme = isDark() ? "light" : "dark";
            pref("canvas-theme", root.dataset.theme);
            refreshPanel();
            requestDraw();
        },
        panel() { document.body.classList.toggle("panel-open"); },
        help() { $("#help").showModal(); },
        image() { $("#imageInput").click(); },
        remove() { if (selected()) commit([[selectedId, null]]); },
        duplicate() {
            if (!selected()) return;
            const id = newId();
            commit([[id, { ...Shapes.translate(selected(), 20, 20), z: topZ(shapes()) }]]);
            select(id);
        },
        forward: () => reorder(selectedId, shapes(selected()?.layer), 1),
        backward: () => reorder(selectedId, shapes(selected()?.layer), -1),
        addLayer() {
            const id = newId(), n = layers().length + 1;
            commit([[id, { kind: "layer", z: topZ(layers()), name: `Layer ${n}`, visible: true }]]);
            setLayer(id);
        },
        layerUp: () => reorder(activeLayer, layers(), 1),
        layerDown: () => reorder(activeLayer, layers(), -1),
        renameLayer: () => startRename(activeLayer),
        removeLayer() {
            if (layers().length < 2) return toast("A drawing needs at least one layer.");
            commit([...shapes(activeLayer).map(([id]) => [id, null]), [activeLayer, null]]);
        },
    };
    const isDark = () => {
        const set = document.documentElement.dataset.theme;
        return set ? set === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    };

    function reorder(id, list, by) {
        const i = list.findIndex(([k]) => k === id), j = i + by;
        if (i < 0 || j < 0 || j >= list.length) return;
        const [a, b] = [list[i], list[j]];
        const [za, zb] = a[1].z === b[1].z ? [a[1].z + by, b[1].z] : [b[1].z, a[1].z];
        commit([[a[0], { ...a[1], z: za }], [b[0], { ...b[1], z: zb }]]);
    }

    function setTool(name) {
        if (editing) textEditor.blur();
        cancelGesture();
        if (tool !== "eyedropper") previousTool = tool;
        tool = name;
        if (name !== "select") selectedId = null;
        stage.dataset.tool = name;
        refreshPanel();
        requestDraw();
    }

    function setLayer(id) {
        activeLayer = id;
        if (selected() && selected().layer !== id) selectedId = null;
        refreshPanel();
        requestDraw();
    }

    // Changes the pen, and the selected shape if there is one.
    function setStyle(prop, value) {
        style[prop] = value;
        const s = selected();
        if (s && (prop !== "fill" || s.fill !== undefined)) {
            const patch = { [prop]: value };
            if (prop === "width" && s.type === "text") patch.size = 12 + value * 4;
            commit([[selectedId, { ...s, ...patch }]], `${prop}:${selectedId}`);
        }
        refreshPanel();
    }

    // ---------------------------------------------------------------- toolbar and side panel
    const icon = (name) => {
        const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
        svg.setAttribute("class", "icon");
        svg.setAttribute("aria-hidden", "true");
        const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
        use.setAttribute("href", `#i-${name}`);
        svg.append(use);
        return svg;
    };

    let renaming = null;
    function startRename(id) {
        renaming = id;
        refreshLayers();
        $("#layerName")?.select();
    }
    function endRename(input, keep) {
        const id = renaming;
        if (!id) return;
        renaming = null;
        const name = input.value.trim(), layer = ents.get(id);
        if (keep && layer && name && name !== layer.name) commit([[id, { ...layer, name }]]);
        else refreshLayers();
    }

    function refreshLayers() {
        if (renaming && $("#layerName") && ents.has(renaming)) return; // keep typing undisturbed
        $("#layers").replaceChildren(...layers().reverse().map(([id, layer]) => {
            const li = document.createElement("li");
            li.classList.toggle("active", id === activeLayer);
            if (id === renaming) {
                const input = document.createElement("input");
                Object.assign(input, { id: "layerName", value: layer.name, maxLength: 40 });
                input.setAttribute("aria-label", "Layer name");
                input.addEventListener("blur", () => endRename(input, true));
                input.addEventListener("keydown", (e) => {
                    e.stopPropagation();
                    if (e.key === "Enter") endRename(input, true);
                    if (e.key === "Escape") endRename(input, false);
                });
                li.append(input);
            } else {
                const name = document.createElement("button");
                name.className = "name";
                name.textContent = layer.name;
                name.setAttribute("aria-pressed", id === activeLayer);
                name.addEventListener("click", () => { if (id !== activeLayer) setLayer(id); });
                li.addEventListener("dblclick", () => startRename(id));
                li.append(name);
            }
            const eye = document.createElement("button");
            eye.append(icon(layer.visible ? "eye" : "eye-off"));
            eye.className = "eye";
            eye.title = layer.visible ? "Hide layer" : "Show layer";
            eye.setAttribute("aria-label", `${eye.title}: ${layer.name}`);
            eye.addEventListener("click", () => commit([[id, { ...ents.get(id), visible: !layer.visible }]]));
            li.append(eye);
            return li;
        }));
    }

    function refreshPanel() {
        document.querySelectorAll(".tool").forEach((b) => b.setAttribute("aria-pressed", b.id === tool));
        document.querySelectorAll("#swatches button").forEach((b) =>
            b.setAttribute("aria-pressed", b.dataset.color === style.color));
        $("#colorPicker").value = style.color;
        $("#slider").value = style.width;
        $("#sizeValue").textContent = `${style.width} px`;
        $("#opacity").value = Math.round(style.opacity * 100);
        $("#opacityValue").textContent = `${Math.round(style.opacity * 100)}%`;
        $("#fillColor").checked = style.fill;
        for (const range of document.querySelectorAll("input[type=range]")) {
            range.style.setProperty("--at", `${((range.value - range.min) / (range.max - range.min)) * 100}%`);
        }
        const dot = $("#sizePreview").style;
        dot.width = dot.height = `${style.width}px`;
        dot.background = style.color;
        dot.opacity = style.opacity;
        $("#undo").disabled = !undoStack.length;
        $("#redo").disabled = !redoStack.length;
        $("#grid").setAttribute("aria-pressed", showGrid);
        $("#theme").setAttribute("aria-pressed", isDark());
        $("#selection").hidden = !selected();
        refreshLayers();
    }

    let toastTimer;
    function toast(message) {
        $("#toast").textContent = message;
        $("#toast").classList.add("show");
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => $("#toast").classList.remove("show"), 3500);
    }

    document.querySelectorAll(".tool").forEach((b) => b.addEventListener("click", () => setTool(b.id)));
    document.querySelectorAll("[data-action]").forEach((b) =>
        b.addEventListener("click", () => actions[b.dataset.action]()));
    document.querySelectorAll("#swatches button").forEach((b) => {
        b.style.background = b.dataset.color;
        b.addEventListener("click", () => setStyle("color", b.dataset.color));
    });
    $("#colorPicker").addEventListener("input", (e) => setStyle("color", e.target.value));
    $("#slider").addEventListener("input", (e) => setStyle("width", Number(e.target.value)));
    $("#opacity").addEventListener("input", (e) => setStyle("opacity", e.target.value / 100));
    $("#fillColor").addEventListener("change", (e) => setStyle("fill", e.target.checked));
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", refreshPanel);

    // ---------------------------------------------------------------- keyboard
    const toolKeys = {};
    document.querySelectorAll(".tool[data-key]").forEach((b) => (toolKeys[b.dataset.key] = b.id));

    window.addEventListener("keydown", (e) => {
        if (e.target.matches("input:not([type=range], [type=checkbox]), textarea") || document.querySelector("dialog[open]")) return;
        const key = e.key.toLowerCase(), mod = e.ctrlKey || e.metaKey;
        const run = (fn) => { e.preventDefault(); fn(); };
        if (mod) {
            if (key === "z") run(e.shiftKey ? redo : undo);
            else if (key === "y") run(redo);
            else if (key === "s") run(saveImage);
            else if (key === "d") run(actions.duplicate);
            else if (key === "=" || key === "+") run(actions.zoomIn);
            else if (key === "-") run(actions.zoomOut);
            else if (key === "0") run(fit);
            return;
        }
        if (e.altKey) return;
        const nudge = { arrowleft: [-1, 0], arrowright: [1, 0], arrowup: [0, -1], arrowdown: [0, 1] }[key];
        if (key === " ") {
            if (e.target.matches("button, input")) return; // Space presses the focused control
            run(() => { spaceHeld = true; stage.classList.add("space"); });
        } else if (nudge && selected() && !e.target.matches("[type=range]")) {
            const by = e.shiftKey ? 10 : 1;
            run(() => commit([[selectedId, Shapes.translate(selected(), nudge[0] * by, nudge[1] * by)]], `nudge:${selectedId}`));
        } else if (key === "delete" || key === "backspace") run(actions.remove);
        else if (key === "escape") { cancelGesture(); select(null); document.body.classList.remove("panel-open"); }
        else if (key === "]") actions.forward();
        else if (key === "[") actions.backward();
        else if (key === "?") actions.help();
        else if (toolKeys[key]) setTool(toolKeys[key]);
    });
    const dropSpace = () => { spaceHeld = false; stage.classList.remove("space"); };
    window.addEventListener("keyup", (e) => { if (e.key === " ") dropSpace(); });
    window.addEventListener("blur", dropSpace);
    window.addEventListener("pagehide", () => { closeText(); if (saveTimer) save(); });

    // ---------------------------------------------------------------- start
    ents = load(storageKey) || blankDrawing();
    activeLayer = layers().at(-1)[0];
    showGrid = pref("canvas-grid") === "1";
    if (pref("canvas-theme")) document.documentElement.dataset.theme = pref("canvas-theme");
    setTool("pencil");

    // Used by collab.js.
    return {
        on: (name, fn) => listeners[name].push(fn),
        entries: () => [...ents],
        load,
        applyRemote: apply,
        replaceAll(list) {
            ents = new Map(list);
            apply([]);
        },
        forgetHistory() { undoStack = []; redoStack = []; refreshPanel(); },
        useStorage(key) { if (saveTimer) save(); storageKey = key; },
        peerLive, peerCursors, requestDraw, toast,
    };
})();
