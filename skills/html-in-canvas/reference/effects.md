# Effects and options

## `g.draw(layer, options)`
| Option | Default | What it does |
|---|---|---|
| `matrix` | where CSS put it | `{ x, y, z, rotateX, rotateY, rotateZ, scale, perspective }`. `x, y` is where the layer's centre goes, in stage px. Angles in degrees. `perspective` is 1800; lower is more dramatic. A `DOMMatrix` from element px to stage px also works |
| `effects` | none | `[["name", { … }], …]`, applied in order to the layer |
| `opacity` | 1 | |
| `light` | 0 | 0..1 shading from a lamp at the upper left. A flat layer keeps its exact colours |
| `gloss` | 0 | 0..1 highlight when the surface faces the lamp. Use with a tilt or a bend |
| `bend` | 0 | degrees of cylinder curve across the width: 20 is a gentle page, 70 a can label |
| `blend` | normal | `add`, `screen`, `multiply` |

`g.post("name", { … })` applies an effect to everything drawn, after the last layer.

`HIC.mount(scene, { layers, background, density })`: `density` is canvas px per CSS px, at least 2 by default so tilted type stays sharp. Lower it to 1 if a live page is slow.

`hic.where(layer, ".selector")` returns `{ at: [x, y], w, h }` for an element inside a layer, in that layer's px. Aim `lens` with it instead of guessing coordinates. For `ripple`'s `center`, divide by the layer's width and height.

## Effects
`p` runs 0..1. At 0 the layer is untouched. At 1 it is untouched again, or for transitions it is exactly the `to` layer.

| Effect | Parameters (defaults) | Suits |
|---|---|---|
| `liquid` | `p`, `to`, `amount` 160 px, `scale` 260 px | One idea melting into the next. The all-round transition |
| `peel` | `p`, `to`, `radius` 130 px, `angle` 0.28 rad, `back` | Turning a page: documents, chapters, "here's what's underneath" |
| `dissolve` | `p`, `to` (optional), `scale` 90 px, `edge` 0.06, `color` | Something ending: cost burned off, an old plan gone |
| `mosaic` | `p`, `to`, `block` 90 px | Resolution, data, a reveal that comes into focus |
| `ripple` | `p`, `center` [0..1, 0..1], `amount` 28 px, `width` 120 px | A click, a drop, an announcement landing |
| `shine` | `p`, `angle` 0.35 rad, `width` 0.16, `strength` 0.35 | A glint across a card, badge or logo |
| `lens` | `at` [px, px], `radius` [px, px], `round` px, `zoom` 1.35, `edge` 0.35, `split` 0.012 | Magnifying one number. For a circle set `round` to the radius; for a glass bar make it smaller than `radius` |
| `tiltshift` | `focus` 0.5, `range` 0.18, `amount` 18 px | Pulling focus to one row |
| `wave` | `phase` (loops 0..1), `amount` 14 px, `cycles` 2 | A flag, cloth, water |
| `chroma` | `amount` 6 px, `angle` | A quick jolt. Bring it back to 0 |
| `glitch` | `amount` 24 px, `seed`, `band` 26 px | A failure, a hack, "this breaks". Step `seed` every 2–3 frames |
| `halftone` | `amount` 1, `cell` 9 px, `angle`, `ink`, `paper` | Printed posters and stills. Keep the headline on its own clean layer |
| `crt` | `amount` 1, `line` 4 px | Old software, retro. Usually a `post` |

**Timing:** transitions 0.7–1.2 s. `ripple` 0.9–1.4 s. `shine` 0.6–0.9 s. Tilts 0.6–1.2 s with an ease in and out. Hold clean type for at least 1.2 s on either side.

**A transition between two layers:** stack them in the same place and draw only the outgoing one. It turns into the other:
```js
g.draw("#before", { effects: [["peel", { p: seg(t, .4, .6), to: "#after" }]] });
```
The page can also run one for you: `await HIC.transition(fromEl, toEl, "liquid", { duration: 900 })`. It returns false when there's no support or the viewer prefers reduced motion, so you can use a CSS fade instead. This is what the slide deck uses.

## Writing your own
```js
HIC.effect("scan", {
  params: { p: 0, tint: "#39d98a" },
  glsl: `
    vec4 c = tex(uv);
    float line = exp(-pow((uv.y - p) * size.y / 40.0, 2.0));
    return vec4(mix(c.rgb, tint.rgb * c.a, line * 0.5), c.a);`,
});
```
- The body returns **premultiplied** colour: keep `rgb` no larger than `a`.
- In scope: `uv` (0..1, y down), `size` (CSS px), `tex(uv)` (transparent outside the layer), `texIn(uv)` (repeats the edge instead), `noise(p)`, `hash(p)`.
- Each param is a uniform of the same name: a number, an `[x, y]` to `[x, y, z, w]` array, a CSS colour (arrives as `vec4`), or a layer. Declare a layer with `{ layer: null }` and read it with `texOf(name, uv)`.
- Make it do nothing at 0 and settle at 1. Use px for distances, so it looks the same at any size.
- Don't use a clock or `Math.random()`. Pass time in as a param.
