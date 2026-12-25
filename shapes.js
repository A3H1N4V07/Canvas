// Shape geometry, drawing and validation. Shared by the browser and server.js.
const Shapes = (() => {
    const FREEHAND = ["pencil", "brush"];
    const BOXES = ["rectangle", "square", "circle", "triangle", "pentagon", "hexagon"];
    const LINES = ["line", "arrow", "curve"];
    const LINE_HEIGHT = 1.25;
    const FONT = "system-ui, Arial, sans-serif";

    // Width / height of each shape when Shift keeps it regular.
    const ASPECT = { triangle: 1.1547, pentagon: 1.0515, hexagon: 0.866 };

    // Corners of a regular polygon, stretched to fill a 1 x 1 box.
    const unitPolygon = (sides) => {
        const pts = Array.from({ length: sides }, (_, i) => {
            const a = (i * 2 * Math.PI) / sides - Math.PI / 2;
            return [Math.cos(a), Math.sin(a)];
        });
        const b = pointBounds(pts);
        return pts.map(([x, y]) => [(x - b.x) / b.w, (y - b.y) / b.h]);
    };

    function pointBounds(pts) {
        let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
        for (const [x, y] of pts) {
            x1 = Math.min(x1, x); y1 = Math.min(y1, y);
            x2 = Math.max(x2, x); y2 = Math.max(y2, y);
        }
        return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    }

    const POLYGONS = { triangle: unitPolygon(3), pentagon: unitPolygon(5), hexagon: unitPolygon(6) };

    const curvePoint = ([a, c, b], t) => [0, 1].map(
        (i) => (1 - t) ** 2 * a[i] + 2 * (1 - t) * t * c[i] + t * t * b[i]
    );

    let measureCtx;
    function measureText(o) {
        measureCtx ||= document.createElement("canvas").getContext("2d");
        measureCtx.font = `${o.size}px ${FONT}`;
        const lines = o.text.split("\n");
        return {
            w: Math.max(4, ...lines.map((l) => measureCtx.measureText(l).width)),
            h: lines.length * o.size * LINE_HEIGHT,
        };
    }

    // The box around a shape, ignoring its line thickness.
    function bounds(o) {
        if (o.type === "text") return { x: o.x, y: o.y, ...measureText(o) };
        if (o.type === "curve") {
            return pointBounds(Array.from({ length: 21 }, (_, i) => curvePoint(o.pts, i / 20)));
        }
        if (o.pts) return pointBounds(o.pts);
        return { x: o.x, y: o.y, w: o.w, h: o.h };
    }

    const arrowHead = (o) => 10 + o.width * 2;

    // The box around everything a shape paints.
    function paintedBounds(o) {
        const b = bounds(o);
        let pad = o.type === "image" || o.type === "text" ? 2 : o.width / 2 + 2;
        if (o.type === "brush") pad += 20;
        if (o.type === "arrow") pad += arrowHead(o);
        return { x: b.x - pad, y: b.y - pad, w: b.w + pad * 2, h: b.h + pad * 2 };
    }

    // Applies fn to every point of a shape and its erased marks. k scales widths.
    function mapPoints(o, fn, k = 1) {
        const n = { ...o };
        if (o.pts) n.pts = o.pts.map(fn);
        else [n.x, n.y] = fn([o.x, o.y]);
        if (o.erased) {
            n.erased = o.erased.map((m) => ({ width: m.width * k, pts: m.pts.map(fn) }));
        }
        return n;
    }

    const translate = (o, dx, dy) => mapPoints(o, ([x, y]) => [x + dx, y + dy]);

    // Stretches a shape so that box `from` becomes box `to`.
    function resize(o, from, to) {
        const sx = from.w ? to.w / from.w : 1;
        const sy = from.h ? to.h / from.h : 1;
        const n = mapPoints(
            o,
            ([x, y]) => [to.x + (x - from.x) * sx, to.y + (y - from.y) * sy],
            Math.sqrt(sx * sy)
        );
        if (o.w !== undefined) { n.w = o.w * sx; n.h = o.h * sy; }
        if (o.type === "text") n.size = o.size * sy;
        return n;
    }

    // A smooth path through freehand points.
    function tracePoints(ctx, pts) {
        ctx.beginPath();
        ctx.moveTo(...pts[0]);
        if (pts.length === 1) ctx.lineTo(...pts[0]);
        for (let i = 1; i < pts.length - 1; i++) {
            const [x, y] = pts[i], [nx, ny] = pts[i + 1];
            ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
        }
        if (pts.length > 1) ctx.lineTo(...pts[pts.length - 1]);
    }

    function eraseMark(ctx, mark) {
        ctx.save();
        ctx.globalCompositeOperation = "destination-out";
        ctx.lineCap = ctx.lineJoin = "round";
        ctx.lineWidth = mark.width;
        tracePoints(ctx, mark.pts);
        ctx.stroke();
        ctx.restore();
    }

    function drawPlain(ctx, o, scale, getImage) {
        ctx.save();
        ctx.globalAlpha = o.opacity;
        ctx.strokeStyle = ctx.fillStyle = o.color;
        ctx.lineWidth = o.width;
        ctx.lineCap = ctx.lineJoin = "round";
        if (o.type === "text") {
            ctx.font = `${o.size}px ${FONT}`;
            ctx.textBaseline = "middle";
            o.text.split("\n").forEach((line, i) =>
                ctx.fillText(line, o.x, o.y + (i + 0.5) * o.size * LINE_HEIGHT));
        } else if (o.type === "image") {
            const img = getImage(o.src);
            if (img) ctx.drawImage(img, o.x, o.y, o.w, o.h);
        } else if (FREEHAND.includes(o.type)) {
            if (o.type === "brush") {
                ctx.shadowColor = o.color;
                ctx.shadowBlur = 15 * scale; // shadows ignore the canvas transform
            }
            tracePoints(ctx, o.pts);
            ctx.stroke();
        } else if (LINES.includes(o.type)) {
            const a = o.pts[0], b = o.pts[o.pts.length - 1];
            ctx.beginPath();
            ctx.moveTo(...a);
            if (o.type === "curve") ctx.quadraticCurveTo(...o.pts[1], ...b);
            else ctx.lineTo(...b);
            if (o.type === "arrow") {
                const angle = Math.atan2(b[1] - a[1], b[0] - a[0]);
                const tip = (d) => [
                    b[0] - arrowHead(o) * Math.cos(angle + d),
                    b[1] - arrowHead(o) * Math.sin(angle + d),
                ];
                ctx.moveTo(...tip(-0.5));
                ctx.lineTo(...b);
                ctx.lineTo(...tip(0.5));
            }
            ctx.stroke();
        } else {
            ctx.beginPath();
            if (o.type === "circle") {
                ctx.ellipse(o.x + o.w / 2, o.y + o.h / 2, o.w / 2, o.h / 2, 0, 0, 2 * Math.PI);
            } else if (POLYGONS[o.type]) {
                for (const [x, y] of POLYGONS[o.type]) ctx.lineTo(o.x + x * o.w, o.y + y * o.h);
                ctx.closePath();
            } else {
                ctx.rect(o.x, o.y, o.w, o.h);
            }
            o.fill ? ctx.fill() : ctx.stroke();
        }
        ctx.restore();
    }

    // Erased marks must only cut their own shape, so those shapes are drawn on a spare canvas.
    const spares = new WeakMap();
    function draw(ctx, o, scale, getImage) {
        if (!o.erased) return drawPlain(ctx, o, scale, getImage);
        const { canvas } = ctx;
        let spare = spares.get(canvas);
        if (!spare) spares.set(canvas, (spare = document.createElement("canvas").getContext("2d")));
        spare.canvas.width = canvas.width; // also clears it
        spare.canvas.height = canvas.height;
        spare.setTransform(ctx.getTransform());
        drawPlain(spare, o, scale, getImage);
        o.erased.forEach((m) => eraseMark(spare, m));
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.drawImage(spare.canvas, 0, 0);
        ctx.restore();
    }

    // ---- Validation: saved files and other people's edits are not trusted. ----
    const num = (v, lo = -1e5, hi = 1e5) => Number.isFinite(v) && v >= lo && v <= hi;
    const points = (p, min, max) =>
        Array.isArray(p) && p.length >= min && p.length <= max &&
        p.every((q) => Array.isArray(q) && q.length === 2 && num(q[0]) && num(q[1]));

    const validId = (id) => typeof id === "string" && /^[\w-]{1,40}$/.test(id);

    // Returns a clean copy holding only known fields, or null.
    function clean(v) {
        if (!v || typeof v !== "object" || !num(v.z, -1e9, 1e9)) return null;
        if (v.kind === "layer") {
            if (typeof v.name !== "string") return null;
            return { kind: "layer", z: v.z, name: v.name.slice(0, 40), visible: v.visible !== false };
        }
        if (v.kind !== "shape" || !validId(v.layer)) return null;
        if (!/^#[0-9a-f]{6}$/i.test(v.color) || !num(v.width, 0.01, 1000) || !num(v.opacity, 0, 1)) return null;
        const o = {
            kind: "shape", type: v.type, layer: v.layer, z: v.z,
            color: v.color, width: v.width, opacity: v.opacity,
        };
        if (FREEHAND.includes(v.type) || LINES.includes(v.type)) {
            const line = LINES.includes(v.type), n = v.type === "curve" ? 3 : 2;
            if (!points(v.pts, line ? n : 1, line ? n : 50000)) return null;
            o.pts = v.pts;
        } else {
            if (!num(v.x) || !num(v.y)) return null;
            o.x = v.x; o.y = v.y;
            if (v.type === "text") {
                if (typeof v.text !== "string" || !num(v.size, 1, 5000)) return null;
                o.text = v.text.slice(0, 5000); o.size = v.size;
            } else if (BOXES.includes(v.type) || v.type === "image") {
                if (!num(v.w, 0) || !num(v.h, 0)) return null;
                o.w = v.w; o.h = v.h;
                if (v.type === "image") {
                    // Only embedded pictures, so a drawing can never load a remote address.
                    if (typeof v.src !== "string" || !/^data:image\/(png|jpeg|webp);base64,/.test(v.src)) return null;
                    o.src = v.src;
                } else o.fill = !!v.fill;
            } else return null;
        }
        if (v.erased !== undefined) {
            if (!Array.isArray(v.erased) || v.erased.length > 5000) return null;
            if (!v.erased.every((m) => m && num(m.width, 0.001, 5000) && points(m.pts, 1, 50000))) return null;
            o.erased = v.erased.map((m) => ({ width: m.width, pts: m.pts }));
        }
        return o;
    }

    return {
        FREEHAND, BOXES, LINES, ASPECT, LINE_HEIGHT, FONT,
        bounds, paintedBounds, translate, resize, draw, eraseMark, clean, validId,
    };
})();

if (typeof module !== "undefined") module.exports = Shapes;
