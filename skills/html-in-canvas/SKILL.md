---
name: html-in-canvas
description: Draw live HTML inside a WebGL canvas with Chrome's HTML in Canvas API, so real type, charts and UI can be bent, lit, tilted in 3D, seen through glass, rippled, dissolved or page-turned while staying real HTML. Seneca's first choice for anything that moves or is interactive. Use alongside gif-create, video-create, video-edit, graphic, slides and interactive-guide whenever a piece has a transition, a 3D or camera move, a reveal, a lens or glass effect, a texture, or a product screen on a surface, and whenever someone asks for "HTML in canvas", "drawElementImage", "shader effects on text", "3D UI", "liquid glass" or "page curl".
---

# HTML in Canvas: real layout, with a GPU under it

CSS can lay out type beautifully but can only move it as flat boxes. WebGL can do anything to a surface but can't set type. Since Chrome 157 (November 2026) a canvas can draw live HTML, so you no longer choose: write the piece as ordinary HTML and CSS, then hand it to a shader. The text stays selectable, focusable, clickable and readable by a screen reader.

Paths below are relative to this skill's base directory.

## 1. Reach for it first
Seneca renders in its own Chromium, so for **PNG, GIF and MP4 there is no compatibility question: it always works.** For HTML that people open, Chrome and Edge 157+ get the canvas, and every other browser gets the same page as plain HTML from the same source.

So start from "what should the canvas do here?", not "is it worth it?". Every moving or interactive piece should have at least one moment only a canvas can do. If you decide against it, say why in your report.

| The content wants to… | Use |
|---|---|
| Change from one state to another (before/after, slide to slide, old plan to new) | `liquid`, `peel`, `dissolve`, `mosaic` |
| Show a screen, card, page or chart as an object | `matrix` tilt with `light`, `gloss`, `bend` |
| Point at one number in a dense layout | `lens`, or `tiltshift` around its row |
| Land an impact, a click, a launch | `ripple`, `shine` |
| Feel printed, broadcast, broken, or on fabric | `halftone`, `crt`, `glitch`, `wave` |
| Something else | write the shader (`HIC.effect`, in `reference/effects.md`) |

**Leave it out when** the output is a PDF (canvas prints as a picture, so text stops being text); when a still has no effect on it (the pixels would be the same); for body text people sit and read; or for the moving picture in real footage (see Limits). A chart's bars must not be warped while someone is reading values off them.

**Taste:** one signature effect per piece, used where the message turns. Effects pass through and settle back to clean type. If it would look the same on any other topic, pick a different one.

## 2. Build
The format's own skill still leads: its design pass, sizes, timing and checks all apply. This skill changes how the scene is drawn.

1. Copy a starter next to the output as `name.src.html`, or add HIC to a page you already have:
   - `templates/canvas-motion.src.html`: a loop driven by `renderFrame(t)`. Renders with `gif-create`.
   - `templates/canvas-live.src.html`: an interactive panel that people click and type in.
2. Write the scene as normal HTML and CSS. Each thing that moves separately is a **layer**.
3. Mount the layers and draw them:
   ```js
   const hic = HIC.mount("#scene", { layers: ".layer" });
   window.renderFrame = (t) => {
     $("#count").textContent = Math.round(t * 100);          // 1. change the DOM
     return hic.render((g) => {                              // 2. draw it, and RETURN the promise
       g.draw("#bg");
       g.draw("#card", { matrix: { rotateY: 25 * t }, light: 0.6, effects: [["shine", { p: t }]] });
       g.post("crt", { amount: 0.4 });                       // over the whole stage
     });
   };
   ```
4. Build the page people get:
   ```bash
   node scripts/prepare.mjs name.src.html        # writes name.html: runtime, local images and fonts inlined
   ```
   Always edit the `.src.html` and run this again. **Don't skip it:** Chrome silently leaves `file://` images out of the canvas.

Rules that matter:
- **Return the promise** from `renderFrame`. A canvas paints one frame after the DOM changes, and the renderers wait for it.
- **Same purity rule as gif-create.** Effects have no clock. All motion comes from the numbers you pass.
- **A layer is cut off at its own box.** Give it padding to hold a shadow or an outline.
- **No CSS `transform` on a layer itself.** Animate its children, or pass `matrix`.
- **Write selectors as `#scene .x`, not `#scene > .x`.** Layers move inside a `<canvas>`.
- **Draw order is stacking order.** Later draws go on top, whatever their depth.
- Give the scene a fixed pixel size and scale its parent to fit the window, as the starters do.

### In each format
- **`gif-create`, `video-create`:** as above. In a video, `t` is in seconds. To add HIC to their shells, use a `#scene` inside `#stage`.
- **`graphic`, `banner`:** mount inside the artboard and call `hic.render(...)` once at load. Good for tilted product cards, lens call-outs, halftone.
- **`slides`:** set `data-transition="liquid"` (or `peel`, `dissolve`, `mosaic`) on a slide and run `prepare.mjs` on the deck. Nothing else to write. The slides are only in the canvas while they change, so the PDF, print and other browsers are unaffected.
- **`interactive-guide`:** keep the replica in plain HTML so its targets stay put. Use canvas for the intro, the finish, or a `ripple` where the learner clicked.
- **`video-edit`:** works in a custom overlay page. The canvas is transparent, so it sits over the footage.

## 3. Render and check
```bash
node scripts/check.mjs                                  # can this machine's renderer do it?
node scripts/check.mjs name.html --at 0,0.4,0.8         # both versions, at those times
node ../gif-create/scripts/render-gif.mjs name.html --mp4
```
`check.mjs` writes `name.canvas.*.png` and `name.fallback.*.png`, and fails on script errors, missing images, an empty canvas, outdated API names, and buttons that can't be clicked where they are drawn. Then look yourself:
- The type is crisp and readable whenever a viewer is meant to read it.
- The first and last frames of an effect are clean, with no leftover warp.
- **The fallback says the same thing.** If the meaning lives only in the effect, put it in the HTML too.
- For HTML deliverables, tell the user: "The canvas effects show in Chrome and Edge 157 or later. Safari and Firefox show the same page without them."

Delete the check images when you're done.

## Limits
- **Never drawn, by design:** cross-origin images and iframes, visited-link colours, spelling marks. `prepare.mjs` handles local images; download remote ones first.
- **Footage frames** loaded from disk can't go through the canvas. Keep them in the page and put a transparent canvas on top.
- **Clicks follow `matrix`, not warps.** Under a `ripple` or `lens` the click target stays where it would be without it, so let controls settle before asking for a click.
- **Libraries lag.** Three.js, PixiJS and Babylon.js support depends on the exact version, and some still use removed names and draw nothing. Use `hic.js` unless the piece needs a full 3D scene; for modelled 3D, use `blender`.

`reference/effects.md` has every effect and option. `reference/api.md` has the browser API itself, what changed in 2026, and what we measured.
