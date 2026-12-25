# Canvas

A drawing app that runs in the browser, written in plain HTML, CSS and JavaScript.

## Run it

Open `index.html` in a browser. Everything works except live sharing.

To draw with other people, install [Node.js](https://nodejs.org), then run:

```bash
npm install
npm start
```

Open http://localhost:3000 and press **Share**.

## What it can do

- Pencil, brush, eraser, paint bucket, eyedropper and text
- Rectangle, square, circle, triangle, pentagon, hexagon, line, arrow and curve
- Select, move, resize, recolor, duplicate and reorder shapes
- Layers you can hide, rename and reorder
- Add pictures by button, drag and drop, or paste
- Zoom, pan, grid and dark mode
- Undo and redo, autosave in the browser, save as PNG
- Mouse, touch and pen, with keyboard shortcuts (press `?`)

## Files

| File | Purpose |
|---|---|
| `index.html`, `style1.css` | Page and styles |
| `shapes.js` | How shapes are measured, drawn and checked |
| `app.js` | The editor |
| `collab.js` | Live sharing in the browser |
| `server.js` | Serves the app and passes edits between people |

## Good to know

- Anyone with a share link can edit that drawing.
- The server keeps shared drawings in memory and drops a room one hour after everyone leaves.
- Icons are from [Lucide](https://lucide.dev) (ISC license).
