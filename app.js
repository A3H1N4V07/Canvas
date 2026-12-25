const canvas = document.querySelector("canvas");
const toolBtns = document.querySelectorAll(".tool");
const fillColor = document.querySelector("#fillColor");
const sizeSlider = document.querySelector("#slider");
const colorBtns = document.querySelectorAll(".colors .option");
const colorPicker = document.querySelector("#colorPicker");
const clearCanvas = document.querySelector(".clearCanvas");
const saveImage = document.querySelector(".saveImg");
const undoButton = document.getElementById("undo");
const redoButton = document.getElementById("redo");
const ctx = canvas.getContext("2d", { willReadFrequently: true });

const MAX_HISTORY = 30;

let prevMouseX;
let prevMouseY;
let snapshot;
let isDrawing = false;
let selectedTool = "pencil";
let brushWidth = 5;
let selectedColor = "#000";
let undoStack = [];
let historyStep = -1;

const setCanvasBackground = () => {
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
};

const saveState = () => {
    undoStack = undoStack.slice(0, historyStep + 1);
    undoStack.push(ctx.getImageData(0, 0, canvas.width, canvas.height));
    if (undoStack.length > MAX_HISTORY) undoStack.shift();
    historyStep = undoStack.length - 1;
};

window.addEventListener("load", () => {
    canvas.width = canvas.clientWidth;
    canvas.height = canvas.clientHeight;
    setCanvasBackground();
    saveState();
});

const paint = () => (fillColor.checked ? ctx.fill() : ctx.stroke());

const drawSquare = (e) => {
    const dx = e.offsetX - prevMouseX;
    const dy = e.offsetY - prevMouseY;
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    ctx.beginPath();
    ctx.rect(prevMouseX, prevMouseY, dx < 0 ? -side : side, dy < 0 ? -side : side);
    paint();
};

const radiusTo = (e) => Math.hypot(e.offsetX - prevMouseX, e.offsetY - prevMouseY);

const drawCircle = (e) => {
    ctx.beginPath();
    ctx.arc(prevMouseX, prevMouseY, radiusTo(e), 0, 2 * Math.PI);
    paint();
};

const drawPolygon = (e, sides) => {
    const radius = radiusTo(e);
    ctx.beginPath();
    for (let i = 0; i < sides; i++) {
        const angle = (i * 2 * Math.PI) / sides - Math.PI / 2;
        ctx.lineTo(prevMouseX + radius * Math.cos(angle), prevMouseY + radius * Math.sin(angle));
    }
    ctx.closePath();
    paint();
};

const drawLine = (e) => {
    ctx.beginPath();
    ctx.moveTo(prevMouseX, prevMouseY);
    ctx.lineTo(e.offsetX, e.offsetY);
    ctx.stroke();
};

const drawArrow = (e) => {
    const angle = Math.atan2(e.offsetY - prevMouseY, e.offsetX - prevMouseX);
    const head = 10 + brushWidth * 2;
    drawLine(e);
    ctx.beginPath();
    ctx.moveTo(e.offsetX - head * Math.cos(angle - 0.5), e.offsetY - head * Math.sin(angle - 0.5));
    ctx.lineTo(e.offsetX, e.offsetY);
    ctx.lineTo(e.offsetX - head * Math.cos(angle + 0.5), e.offsetY - head * Math.sin(angle + 0.5));
    ctx.stroke();
};

const drawFreehand = (e) => {
    ctx.lineTo(e.offsetX, e.offsetY);
    ctx.stroke();
};

const startDraw = (e) => {
    isDrawing = true;
    prevMouseX = e.offsetX;
    prevMouseY = e.offsetY;
    ctx.beginPath();
    ctx.moveTo(prevMouseX, prevMouseY);
    ctx.lineWidth = brushWidth;
    ctx.lineCap = ctx.lineJoin = "round";
    ctx.strokeStyle = selectedTool === "eraser" ? "#fff" : selectedColor;
    ctx.fillStyle = selectedColor;
    ctx.shadowColor = selectedColor;
    ctx.shadowBlur = selectedTool === "brush" ? 15 : 0;
    snapshot = ctx.getImageData(0, 0, canvas.width, canvas.height);
};

const drawing = (e) => {
    if (!isDrawing) return;
    ctx.putImageData(snapshot, 0, 0);
    if (selectedTool === "square") drawSquare(e);
    else if (selectedTool === "circle") drawCircle(e);
    else if (selectedTool === "triangle") drawPolygon(e, 3);
    else if (selectedTool === "pentagon") drawPolygon(e, 5);
    else if (selectedTool === "hexagon") drawPolygon(e, 6);
    else if (selectedTool === "line") drawLine(e);
    else if (selectedTool === "arrow") drawArrow(e);
    else drawFreehand(e);
};

canvas.addEventListener("mousedown", startDraw);
canvas.addEventListener("mousemove", drawing);
window.addEventListener("mouseup", () => {
    if (!isDrawing) return;
    isDrawing = false;
    saveState();
});

toolBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
        document.querySelector(".tool.active").classList.remove("active");
        btn.classList.add("active");
        selectedTool = btn.id;
    });
});

sizeSlider.addEventListener("input", () => (brushWidth = Number(sizeSlider.value)));

colorBtns.forEach((btn) => {
    btn.addEventListener("click", () => {
        document.querySelector(".colors .selected").classList.remove("selected");
        btn.classList.add("selected");
        selectedColor = btn.contains(colorPicker)
            ? colorPicker.value
            : getComputedStyle(btn).backgroundColor;
    });
});
colorPicker.addEventListener("input", () => (selectedColor = colorPicker.value));

const goTo = (step) => {
    if (step < 0 || step >= undoStack.length) return;
    historyStep = step;
    ctx.putImageData(undoStack[step], 0, 0);
};
undoButton.addEventListener("click", () => goTo(historyStep - 1));
redoButton.addEventListener("click", () => goTo(historyStep + 1));

clearCanvas.addEventListener("click", () => {
    setCanvasBackground();
    saveState();
});

saveImage.addEventListener("click", () => {
    const link = document.createElement("a");
    link.download = `drawing-${Date.now()}.png`;
    link.href = canvas.toDataURL();
    link.click();
});
