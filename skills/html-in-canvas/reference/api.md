# The browser API, and what we measured

`templates/hic.js` wraps all of this. Read on only to work without it or to debug it.

## Support (checked 28 December 2026)
| Browser | |
|---|---|
| Chrome, Edge 157+ | On by default. Chrome 157 reached stable in November 2026 |
| Chromium 147–156 | Behind a flag or origin trial, with **different names** |
| Safari, Firefox | No |

Seneca pins Playwright 1.63.0, which ships Chromium 159. Before that it pinned 1.59.1, which ships Chromium 147 and can't do this. Don't lower the pin.

## Shape
```html
<canvas id="c" width="1200" height="800" content="drawable">
  <div id="card" drawable>Any HTML</div>
</canvas>
```
```js
const ok = (() => { const c = document.createElement("canvas"); c.setAttribute("content", "drawable"); return c.content === "drawable"; })();
c.addEventListener("paint", (e) => {              // fires when a drawable changes; e.changedElements lists which
  ctx.drawElementImage(card, 0, 0);               // 2D: clicks and focus follow automatically
});
c.requestPaint();                                 // ask for a paint event even if nothing changed
```
- **WebGL:** allocate the texture first, then `gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, card)`. Size it with `c.getElementImageDefaultSize(card)`. Then tell the browser where you drew it: `c.updateElementGeometry(card, { canvasTransform: domMatrix })`.
- **WebGPU:** `queue.drawElementImageToTexture(source, destination)`.
- Children of a supporting canvas never show by themselves. In other browsers they don't show either, so an unsupported page has to take them out of the canvas. `HIC.mount` avoids this by only creating the canvas when it's supported.

## Names that changed during the trial
Tutorials and model memory are full of these. They no longer exist:

| Old | Now |
|---|---|
| `<canvas layoutsubtree>` | `<canvas content="drawable">`, plus `drawable` on each element |
| `texElementImage2D(…)` | `texElementSubImage2D(target, level, x, y, element)` on an allocated texture |
| `copyElementImageToTexture` | `drawElementImageToTexture` |
| `el.style.transform = ctx.drawElementImage(…)` | nothing: 2D syncs itself, and the call returns `undefined` |

## Measured in Chromium 159
- **`file://` images are dropped from snapshots with no error or warning**, both `<img>` and CSS backgrounds. Data URIs and same-origin HTTP images are drawn.
- `canvasTransform` works in the canvas's **CSS px**, not its pixel grid. Perspective matrices work: clicks land correctly on a tilted panel.
- A CSS `transform` on the drawable itself is applied inside the snapshot and clipped to the element's box.
- Snapshots upload with straight alpha unless `UNPACK_PREMULTIPLY_ALPHA_WEBGL` is set.
- A newly created canvas can reach the screen one frame late, which shows as a flash if you swap content into it. `HIC.transition` covers that frame.
- Two renders of the same 120-frame loop were byte-identical.

## Sources
- Chrome: https://developer.chrome.com/blog/html-in-canvas and https://developer.chrome.com/blog/html-in-canvas-ot-changes
- Explainer: https://github.com/WICG/html-in-canvas
