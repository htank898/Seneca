/* seneca:hic 1. HTML in Canvas runtime. One file, no dependencies.
   Draws live HTML into a WebGL canvas, so shaders and 3D can work on real type and layout while the
   HTML stays selectable, focusable and clickable. Needs Chrome/Edge 157+ (content="drawable").
   Anywhere else the same HTML stays in the page as ordinary DOM and effects are skipped.

     const hic = HIC.mount("#scene", { layers: ".layer" });
     await hic.render((g) => {
       g.draw("#bg");
       g.draw("#card", { matrix: { rotateY: 30, z: 80 }, light: 0.5, effects: [["shine", { p: t }]] });
       g.post("crt", { amount: 0.6 });
     });

   Set window.HIC_OFF = true before this script to force the fallback. */
window.HIC = (function () {
  "use strict";
  const supported = !window.HIC_OFF && (() => {
    const c = document.createElement("canvas");
    c.setAttribute("content", "drawable");
    // Check the markup, not just the method: some flagged builds have the method but ignore the attribute.
    return c.content === "drawable" && typeof c.updateElementGeometry === "function" &&
      typeof WebGL2RenderingContext !== "undefined" &&
      "texElementSubImage2D" in WebGL2RenderingContext.prototype && !!c.getContext("webgl2");
  })();

  /* ---------------------------------------------------------------- effects
     Each effect is a GLSL body returning premultiplied colour. In scope:
       uv         0..1 across the element, y down        size   element size in CSS px
       tex(uv)    the element (transparent outside)      noise(p), hash(p)   deterministic
     Every key in `params` is a uniform of the same name. Numbers, [x,y], [x,y,z], [x,y,z,w],
     colour strings (vec4) and layers (sampler2D, read with texOf(name, uv)) are allowed.
     All motion comes from the params: there is no clock, so frames render the same every time. */
  const NONE = { layer: null };
  const effects = {
    // A drop hits the page: one ring travels out from `center` as p goes 0..1. Flat at p = 0 and 1.
    ripple: { params: { p: 0, center: [0.5, 0.5], amount: 28, width: 120 }, glsl: `
      vec2 d = (uv - center) * size; float r = length(d);
      float front = p * (length(max(center, 1.0 - center) * size) + width * 2.0) - width;
      float x = (r - front) / width;
      float k = sin(x * 6.2831853) * exp(-x * x * 3.0) * smoothstep(0.0, 0.08, p) * (1.0 - smoothstep(0.8, 1.0, p));
      vec4 c = tex(uv - (r > 0.0 ? d / r : vec2(0.0)) * k * amount / size);
      return c + vec4(vec3(k * 0.10), 0.0) * c.a;` },
    // Cloth or water: a travelling wave. phase 0..1 loops.
    wave: { params: { phase: 0, amount: 14, cycles: 2 }, glsl: `
      float a = 6.2831853 * (uv.x * cycles - phase);
      vec4 c = tex(uv + vec2(0.0, sin(a) * amount / size.y));
      return vec4(c.rgb * (1.0 + 0.012 * amount * cos(a) * 0.5), c.a);` },
    // A glass lens over the element. at and radius in px; round = corner radius (radius.x for a circle).
    lens: { params: { at: [200, 200], radius: [140, 140], round: 140, zoom: 1.35, edge: 0.35, split: 0.012 }, glsl: `
      vec2 q = uv * size - at; vec2 b = radius - round;
      vec2 o = abs(q) - b; float sd = length(max(o, 0.0)) + min(max(o.x, o.y), 0.0) - round;
      if (sd > 0.0) return tex(uv);
      float depth = clamp(-sd / (min(radius.x, radius.y) * edge), 0.0, 1.0);
      float bulge = 1.0 - depth; bulge *= bulge;
      float k = mix(1.0 / zoom, 1.0, bulge * 1.15);
      vec4 c = tex((at + q * k) / size);
      vec4 lo = tex((at + q * k * (1.0 - split * bulge * 4.0)) / size), hi = tex((at + q * k * (1.0 + split * bulge * 4.0)) / size);
      // No colour split across the edge of a card: it would leave a bright fringe.
      float solid = smoothstep(0.97, 1.0, min(lo.a, min(hi.a, c.a)));
      c.r = mix(c.r, lo.r, solid); c.b = mix(c.b, hi.b, solid);
      float rim = smoothstep(3.0, 0.0, abs(sd + 1.5)) * (0.35 + 0.35 * dot(normalize(q + 0.001), normalize(vec2(-1.0, -1.0))));
      return vec4(min(c.rgb + rim * c.a, vec3(c.a)), c.a);` },
    // Colour channels pull apart by `amount` px.
    chroma: { params: { amount: 6, angle: 0 }, glsl: `
      vec2 o = vec2(cos(angle), sin(angle)) * amount / size;
      vec4 a = texIn(uv - o), b = texIn(uv), c = texIn(uv + o);
      return vec4(a.r, b.g, c.b, max(a.a, max(b.a, c.a)));` },
    // Eaten away by noise, with a coloured edge; reveals layer `to` if given. p 0..1.
    dissolve: { params: { p: 0, to: NONE, scale: 90, edge: 0.06, color: "#ff8a3d" }, glsl: `
      vec2 q = uv * size / scale;
      float n = clamp(noise(q) * 0.6 + noise(q * 2.7) * 0.28 + noise(q * 7.0) * 0.12, 0.0, 1.0);
      float t = p * (1.0 + edge * 2.0) - edge;
      vec4 a = tex(uv), b = texOf(to, uv);
      float gone = step(n, t), rim = smoothstep(edge, 0.0, n - t) * (1.0 - gone) * step(0.0001, p);
      return mix(mix(a, color * a.a, rim), b, gone);` },
    // One layer melts into the next.
    liquid: { params: { p: 0, to: NONE, amount: 160, scale: 260 }, glsl: `
      vec2 q = uv * size / scale;
      vec2 n = vec2(noise(q + 3.1), noise(q + 17.7)) * 2.0 - 1.0;
      float k = smoothstep(0.0, 1.0, clamp(p * 1.6 - noise(q * 0.8 + 9.0) * 0.6, 0.0, 1.0));
      return mix(texIn(uv + n * amount * k / size), texOfIn(to, uv - n * amount * (1.0 - k) / size), k);` },
    // Coarsens into blocks and resolves as the next layer.
    mosaic: { params: { p: 0, to: NONE, block: 90 }, glsl: `
      float k = 1.0 - abs(1.0 - 2.0 * p); float s = max(1.0, block * k * k);
      vec2 u = s <= 1.0 ? uv : (floor(uv * size / s) + 0.5) * s / size;
      return mix(texIn(u), texOfIn(to, u), smoothstep(0.42, 0.58, p));` },
    // The page turns from the bottom right, showing its back, with `to` underneath.
    peel: { params: { p: 0, to: NONE, radius: 130, angle: 0.28, back: "#f3f1ec" }, glsl: `
      vec2 dir = vec2(cos(angle), sin(angle)); vec2 q = uv * size;
      float far = dot(size, dir), line = mix(far + radius, -radius * 3.1416, p);
      float d = dot(q, dir) - line;
      vec4 under = texOf(to, uv);
      if (d > radius) return under;
      float R = radius;
      // Behind the fold line the sheet is still flat; its curled-over part may cover it.
      if (d >= 0.0) {
        float th = asin(clamp(d / R, 0.0, 1.0));
        vec2 lo = (q + dir * (th * R - d)) / size, hi = (q + dir * ((3.14159265 - th) * R - d)) / size;
        vec4 b = texOfEdge(hi), f = tex(lo);
        if (b.a > 0.0) return vec4(mix(back.rgb, tex(hi).rgb, 0.10) * (0.72 + 0.28 * sin(th)), 1.0) * b.a;
        if (f.a > 0.0) return vec4(f.rgb * (1.0 - 0.25 * d / R), f.a);
        return under * (0.6 + 0.4 * smoothstep(0.0, R, d));
      }
      vec2 over = (q + dir * (3.14159265 * R - 2.0 * d + d)) / size;
      vec4 o = texOfEdge(over);
      if (o.a > 0.0) return vec4(mix(back.rgb, tex(over).rgb, 0.10), 1.0) * o.a;
      vec4 c = tex(uv);
      return vec4(c.rgb * (1.0 - 0.22 * exp(d / (R * 0.5)) * step(0.001, p) * step(p, 0.999)), c.a);` },
    // Printed dots. cell in px.
    halftone: { params: { amount: 1, cell: 9, angle: 0.4, ink: "#1a1a1a", paper: "#f6f2e8" }, glsl: `
      mat2 m = mat2(cos(angle), sin(angle), -sin(angle), cos(angle));
      vec2 g = m * (uv * size) / cell; vec2 id = floor(g) + 0.5;
      vec4 s = tex((transpose(m) * id * cell) / size), c = tex(uv);
      float lum = s.a > 0.0 ? dot(s.rgb / s.a, vec3(0.2126, 0.7152, 0.0722)) : 1.0;
      float r = sqrt(1.0 - lum) * 0.75, aa = 0.7 / cell;
      vec4 dots = mix(paper, ink, smoothstep(r + aa, r - aa, length(g - id)) * step(0.02, r));
      return mix(c, dots * c.a, amount);` },
    // Old monitor: curved glass, scanlines, phosphor bleed.
    crt: { params: { amount: 1, line: 4 }, glsl: `
      vec2 q = uv * 2.0 - 1.0; q *= 1.0 + amount * 0.055 * dot(q.yx, q.yx) * vec2(1.0, 1.0);
      vec2 u = q * 0.5 + 0.5; vec2 px = 1.0 / size;
      vec4 c = tex(u);
      vec3 bleed = (tex(u + px * vec2(3.0, 0.0)).rgb + tex(u - px * vec2(3.0, 0.0)).rgb + tex(u + px * vec2(7.0, 0.0)).rgb + tex(u - px * vec2(7.0, 0.0)).rgb) * 0.25;
      c.rgb = mix(c.rgb, max(c.rgb, bleed), 0.6 * amount);
      c.rgb *= 1.0 - amount * 0.22 * (0.5 + 0.5 * cos(u.y * size.y / line * 6.2831853));
      c.rgb *= 1.0 - amount * 0.30 * smoothstep(0.6, 1.5, length(q));
      return c;` },
    // Miniature-photo focus: sharp around `focus` (0..1 down the element), soft away from it.
    tiltshift: { params: { focus: 0.5, range: 0.18, amount: 18 }, glsl: `
      float b = smoothstep(range, range + 0.4, abs(uv.y - focus)) * amount;
      if (b < 0.4) return tex(uv);
      vec4 s = tex(uv); float w = 1.0;
      for (int i = 1; i < 40; i++) {
        float r = sqrt(float(i) / 40.0), a = float(i) * 2.39996323;
        s += texIn(uv + vec2(cos(a), sin(a)) * r * b / size); w += 1.0;
      }
      return s / w;` },
    // A band of light crosses the element. Only brightens what is there.
    shine: { params: { p: 0, angle: 0.35, width: 0.16, strength: 0.35 }, glsl: `
      vec4 c = tex(uv); vec2 d = vec2(cos(angle), sin(angle));
      float reach = d.x + abs(d.y), x = (dot(uv, d) - mix(-width * 2.0, reach + width * 2.0, p)) / width;
      return vec4(min(c.rgb + exp(-x * x * 2.5) * strength * c.a, vec3(c.a)), c.a);` },
    // Horizontal bands slip sideways. Step `seed` to change the pattern; amount 0 is clean.
    glitch: { params: { amount: 24, seed: 0, band: 26 }, glsl: `
      float row = floor(uv.y * size.y / band), n = hash(vec2(row, seed));
      float o = (n > 0.62 ? (hash(vec2(row + 71.0, seed)) * 2.0 - 1.0) : 0.0) * amount / size.x, s = amount * 0.18 / size.x;
      vec4 a = texIn(uv + vec2(o + s, 0.0)), b = texIn(uv + vec2(o, 0.0)), c = texIn(uv + vec2(o - s, 0.0));
      return vec4(a.r, b.g, c.b, max(a.a, max(b.a, c.a)));` },
  };
  // Register your own: HIC.effect("name", { params: {...}, glsl: "return tex(uv);" })
  const effect = (name, def) => { effects[name] = { params: def.params || {}, glsl: def.glsl }; };

  /* ---------------------------------------------------------------- matrices
     Maps an element's own px (origin top left) to stage px. Rotations in degrees. x, y is where the
     element's centre goes; it defaults to where CSS put it. */
  function matrix(o, box, stage) {
    if (o instanceof DOMMatrixReadOnly) return DOMMatrix.fromMatrix(o);
    o = o || {};
    const persp = new DOMMatrix();
    persp.m34 = -1 / (o.perspective || 1800);
    const x = o.x ?? box.x + box.w / 2, y = o.y ?? box.y + box.h / 2;
    return new DOMMatrix().translate(stage.w / 2, stage.h / 2).multiply(persp)
      .translate(x - stage.w / 2, y - stage.h / 2, o.z || 0)
      .rotateAxisAngle(1, 0, 0, o.rotateX || 0).rotateAxisAngle(0, 1, 0, o.rotateY || 0).rotateAxisAngle(0, 0, 1, o.rotateZ || 0)
      .scale(o.scale ?? 1).translate(-box.w / 2, -box.h / 2);
  }

  const colors = new Map();
  function rgba(css) {
    if (!colors.has(css)) {
      const c = document.createElement("canvas"); c.width = c.height = 1;
      const x = c.getContext("2d", { willReadFrequently: true });
      x.fillStyle = css; x.fillRect(0, 0, 1, 1);
      const d = x.getImageData(0, 0, 1, 1).data, a = d[3] / 255;
      colors.set(css, [(d[0] / 255) * a, (d[1] / 255) * a, (d[2] / 255) * a, a]);
    }
    return colors.get(css);
  }

  // Move without resetting video, iframes, focus or CSS animations where the browser can.
  const move = (parent, el, before = null) => {
    if (parent.moveBefore && el.isConnected && parent.isConnected) {
      try { parent.moveBefore(el, before); return; } catch {}
    }
    parent.insertBefore(el, before);
  };
  const warned = new Set();
  const warn = (m) => { if (!warned.has(m)) { warned.add(m); console.warn("[hic] " + m); } };
  // The browser leaves cross-origin images out of snapshots without an error. On file:// that is every local image.
  function warnImages(el) {
    const urls = [];
    const add = (u) => { if (u && !/^(data|blob):/.test(u)) { const x = new URL(u, document.baseURI); if (x.protocol === "file:" || x.origin !== location.origin) urls.push(x.href); } };
    for (const n of [el, ...el.querySelectorAll("*")]) {
      if (n.localName === "img") add(n.currentSrc || n.src);
      if (n.localName === "image") add(n.href && n.href.baseVal);
      for (const p of ["backgroundImage", "maskImage", "borderImageSource"]) {
        for (const m of (getComputedStyle(n)[p] || "").matchAll(/url\("?([^")]+)"?\)/g)) add(m[1]);
      }
    }
    if (urls.length) warn("these images will be missing from the canvas, inline them with prepare.mjs: " + [...new Set(urls)].join(", "));
  }

  /* ---------------------------------------------------------------- WebGL */
  const LIB = `
    float hash(vec2 p) { uvec2 q = uvec2(ivec2(floor(p)) + 32768); uint h = q.x * 374761393u + q.y * 668265263u;
      h = (h ^ (h >> 13)) * 1274126177u; return float((h ^ (h >> 16)) & 0xffffffu) / 16777215.0; }
    float noise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
      return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y); }
    float inside(vec2 u) { return step(0.0, u.x) * step(u.x, 1.0) * step(0.0, u.y) * step(u.y, 1.0); }
    vec4 texOf(sampler2D s, vec2 u) { return texture(s, u) * inside(u); }
    vec4 texOfIn(sampler2D s, vec2 u) { return texture(s, clamp(u, 0.0, 1.0)); }
    vec4 tex(vec2 u) { return texOf(uTex, u); }
    vec4 texIn(vec2 u) { return texOfIn(uTex, u); }
    vec4 texOfEdge(vec2 u) { return vec4(inside(u)); }`;
  const SEGMENTS = 48;

  function createGL(canvas, density) {
    const gl = canvas.getContext("webgl2", { alpha: true, premultipliedAlpha: true, antialias: false, preserveDrawingBuffer: true });
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
    const programs = new Map();
    const pool = [];

    function program(key, vs, fs) {
      if (programs.has(key)) return programs.get(key);
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]]) {
        const s = gl.createShader(type);
        gl.shaderSource(s, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + src);
        gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS) && !gl.isContextLost()) throw new Error(`[hic] shader "${key}": ${gl.getShaderInfoLog(s)}`);
        gl.attachShader(p, s);
      }
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`[hic] link "${key}": ${gl.getProgramInfoLog(p)}`);
      const u = {};
      for (let i = 0; i < gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS); i++) {
        const n = gl.getActiveUniform(p, i).name; u[n] = gl.getUniformLocation(p, n);
      }
      programs.set(key, { p, u });
      return programs.get(key);
    }

    function texture(w, h) {
      const t = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, t);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      return { t, w, h, fbo: null };
    }
    const free = (x) => { if (x) { gl.deleteTexture(x.t); if (x.fbo) gl.deleteFramebuffer(x.fbo); } };
    function target(w, h) {
      let x = pool.find((y) => !y.busy && y.w === w && y.h === h);
      if (!x) {
        x = texture(w, h);
        x.fbo = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, x.fbo);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, x.t, 0);
        pool.push(x);
      }
      x.busy = true;
      return x;
    }

    let msaa = null;
    function sceneBuffer() {
      if (msaa && (msaa.w !== canvas.width || msaa.h !== canvas.height)) { gl.deleteFramebuffer(msaa.fbo); gl.deleteRenderbuffer(msaa.rb); msaa = null; }
      if (!msaa) {
        msaa = { w: canvas.width, h: canvas.height, fbo: gl.createFramebuffer(), rb: gl.createRenderbuffer() };
        gl.bindRenderbuffer(gl.RENDERBUFFER, msaa.rb);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, msaa.w, msaa.h);
        gl.bindFramebuffer(gl.FRAMEBUFFER, msaa.fbo);
        gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, msaa.rb);
      }
      return msaa;
    }

    const FULL = `out vec2 uv; uniform float uFlip; void main() { vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
      uv = vec2(p.x, uFlip > 0.5 ? 1.0 - p.y : p.y); gl_Position = vec4(p * 2.0 - 1.0, 0, 1); }`;

    function pass(name, params, src, w, h, textureOf) {
      const def = effects[name];
      if (!def) throw new Error(`[hic] unknown effect "${name}". Known: ${Object.keys(effects).join(", ")}`);
      for (const k in params) if (!(k in def.params)) throw new Error(`[hic] effect "${name}" has no "${k}". It takes: ${Object.keys(def.params).join(", ")}`);
      const isLayer = (v) => v && typeof v === "object" && "layer" in v;
      const type = (v) => typeof v === "number" ? "float" : typeof v === "string" ? "vec4" : isLayer(v) ? "sampler2D" : "vec" + v.length;
      const decl = Object.entries(def.params).map(([k, v]) => `uniform ${type(v)} ${k};`).join("\n");
      const { p, u } = program("fx:" + name + def.glsl, FULL,
        `uniform sampler2D uTex; uniform vec2 size; in vec2 uv; out vec4 o;\n${decl}\n${LIB}\nvec4 fx() {${def.glsl}\n}\nvoid main() { o = fx(); }`);
      const out = target(src.w, src.h);
      gl.useProgram(p);
      gl.bindFramebuffer(gl.FRAMEBUFFER, out.fbo);
      gl.viewport(0, 0, out.w, out.h);
      gl.disable(gl.BLEND);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, src.t);
      gl.uniform1i(u.uTex, 0); gl.uniform1f(u.uFlip, 0);
      if (u.size) gl.uniform2f(u.size, w, h);
      let unit = 1;
      for (const [k, dflt] of Object.entries(def.params)) {
        let v = params[k] ?? dflt;
        if (!u[k]) continue;
        if (isLayer(dflt)) {
          gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, textureOf(v === dflt ? null : v).t);
          gl.uniform1i(u[k], unit++);
        } else if (typeof dflt === "number") gl.uniform1f(u[k], +v);
        else gl["uniform" + (typeof dflt === "string" ? 4 : dflt.length) + "fv"](u[k], typeof v === "string" ? rgba(v) : v);
      }
      gl.activeTexture(gl.TEXTURE0);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      return out;
    }

    // Bent and lit plane. Row 0 of every texture is the top of the page; only the last blit flips.
    const PLANE_VS = `uniform mat4 uM; uniform vec2 uSize, uStage; uniform float uBend; out vec2 uv; out vec3 vN;
      const int N = ${SEGMENTS};
      void main() { int c = gl_VertexID / 6; int k = gl_VertexID % 6;
        float fx = (float(c) + ((k == 1 || k == 2 || k == 4) ? 1.0 : 0.0)) / float(N); float fy = (k == 2 || k == 4 || k == 5) ? 1.0 : 0.0;
        uv = vec2(fx, fy); vec3 q = vec3(uv * uSize, 0.0); vec3 n = vec3(0, 0, 1);
        if (abs(uBend) > 0.0001) { float a = (fx - 0.5) * uBend, r = uSize.x / uBend;
          q.x = uSize.x * 0.5 + sin(a) * r; q.z = (1.0 - cos(a)) * r; n = vec3(-sin(a), 0.0, cos(a)); }
        vec4 m = uM * vec4(n, 0.0); vN = m.xyz - vec3(uStage * 0.5 * m.w, 0.0);   // undo the perspective centre
        vec4 s = uM * vec4(q, 1.0);
        gl_Position = vec4(s.x / uStage.x * 2.0 - s.w, s.y / uStage.y * 2.0 - s.w, 0.0, s.w); }`;
    const PLANE_FS = `uniform sampler2D uTex; uniform float uAlpha, uLight, uGloss; in vec2 uv; in vec3 vN; out vec4 o;
      void main() { vec4 c = texture(uTex, uv); vec3 n = normalize(vN); if (n.z < 0.0) n = -n;
        float d = dot(n, normalize(vec3(-0.35, -0.55, 0.76))), flat_ = 0.76;
        c.rgb *= mix(1.0, clamp(d / flat_, 0.25, 1.06), uLight);
        vec3 h = normalize(vec3(-0.35, -0.55, 1.76)); c.rgb += uGloss * pow(max(dot(n, h), 0.0), 40.0) * c.a * 0.6;
        o = min(c, vec4(c.a)) * uAlpha; }`;

    function plane(src, w, h, stage, m, o) {
      const { p, u } = program("plane", PLANE_VS, PLANE_FS);
      gl.useProgram(p);
      gl.enable(gl.BLEND);
      if (o.blend === "add") gl.blendFunc(gl.ONE, gl.ONE);
      else if (o.blend === "multiply") gl.blendFunc(gl.DST_COLOR, gl.ONE_MINUS_SRC_ALPHA);
      else if (o.blend === "screen") gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_COLOR);
      else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.bindTexture(gl.TEXTURE_2D, src.t);
      gl.uniform1i(u.uTex, 0);
      gl.uniformMatrix4fv(u.uM, false, m.toFloat32Array());
      gl.uniform2f(u.uSize, w, h); gl.uniform2f(u.uStage, stage.w, stage.h);
      gl.uniform1f(u.uBend, ((o.bend || 0) * Math.PI) / 180);
      gl.uniform1f(u.uAlpha, o.opacity ?? 1); gl.uniform1f(u.uLight, o.light || 0); gl.uniform1f(u.uGloss, o.gloss || 0);
      gl.drawArrays(gl.TRIANGLES, 0, SEGMENTS * 6);
    }

    let empty = null;
    return {
      gl, texture, free, pass, plane,
      empty: () => (empty = empty || texture(1, 1)),
      upload(x, el) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, x.t); gl.texElementSubImage2D(gl.TEXTURE_2D, 0, 0, 0, el); },
      begin(bg) {
        pool.forEach((x) => { x.busy = false; });
        const s = sceneBuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, s.fbo);
        gl.viewport(0, 0, s.w, s.h);
        gl.clearColor(...(bg ? rgba(bg) : [0, 0, 0, 0]));
        gl.clear(gl.COLOR_BUFFER_BIT);
      },
      toScene() { gl.bindFramebuffer(gl.FRAMEBUFFER, msaa.fbo); gl.viewport(0, 0, msaa.w, msaa.h); },
      release(x) { x.busy = false; },
      resolve() {
        const out = target(msaa.w, msaa.h);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, msaa.fbo); gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, out.fbo);
        gl.blitFramebuffer(0, 0, msaa.w, msaa.h, 0, 0, msaa.w, msaa.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
        return out;
      },
      present(src) {
        const { p, u } = program("copy", FULL, `uniform sampler2D uTex; in vec2 uv; out vec4 o; void main() { o = texture(uTex, uv); }`);
        gl.useProgram(p); gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height); gl.disable(gl.BLEND);
        gl.bindTexture(gl.TEXTURE_2D, src.t); gl.uniform1i(u.uTex, 0); gl.uniform1f(u.uFlip, 1);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
      },
      reset() { programs.clear(); pool.length = 0; msaa = null; empty = null; gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); },
      lose() { const x = gl.getExtension("WEBGL_lose_context"); if (x) x.loseContext(); },
    };
  }

  const mounts = new Set();     // live mounts, for scripts/check.mjs

  /* ---------------------------------------------------------------- mount
     mount(scene, { layers, density, background })
       scene    a positioned element. Its size is the stage.
       layers   selector for the elements to draw. Default: the scene's direct children.
     Layers are moved into a <canvas> inside the scene, so write CSS as "#scene .x", not "#scene > .x". */
  function mount(scene, opts = {}) {
    scene = typeof scene === "string" ? document.querySelector(scene) : scene;
    const els = [...(opts.layers ? scene.querySelectorAll(opts.layers) : scene.children)]
      .filter((e) => !["script", "style", "template", "canvas"].includes(e.localName));
    if (!els.length) throw new Error("[hic] mount: no layers found");
    const stage = { w: scene.clientWidth, h: scene.clientHeight };
    if (!stage.w || !stage.h) throw new Error("[hic] mount: the scene has no size yet. Give it a pixel width and height before mounting.");
    const origin = (e) => { let x = 0, y = 0; for (let n = e; n && n !== scene; n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; if (!scene.contains(n.offsetParent)) break; } return { x, y }; };
    const layers = new Map(els.map((el) => {
      const cs = getComputedStyle(el);
      return [el, { el, layer: el, x: origin(el).x, y: origin(el).y, w: el.offsetWidth, h: el.offsetHeight, tex: null, dirty: true,
        css: el.getAttribute("style"), z: cs.zIndex, parent: el.parentNode, next: null }];
    }));
    const find = (e) => {
      if (e && e.layer) return e;
      const el = typeof e === "string" ? scene.querySelector(e) : e, l = layers.get(el);
      if (!l) throw new Error(`[hic] ${typeof e === "string" ? e : "that element"} is not one of the mounted layers`);
      return l;
    };
    // Where an element sits inside its layer, in layer px: { at: [centre x, y], w, h }. For aiming lens, ripple and focus.
    const where = (layer, inner) => {
      const l = find(layer), e = typeof inner === "string" ? l.el.querySelector(inner) : inner;
      if (!e || !l.el.contains(e)) throw new Error(`[hic] where: "${inner}" is not inside that layer`);
      let x = e.offsetWidth / 2, y = e.offsetHeight / 2;
      for (let n = e; n && n !== l.el && l.el.contains(n); n = n.offsetParent) { x += n.offsetLeft; y += n.offsetTop; }
      return { at: [x, y], w: e.offsetWidth, h: e.offsetHeight };
    };
    const api = { supported, scene, where, stage, layer: find, layers: els, canvas: null };
    mounts.add(api);

    if (!supported) {
      // Same HTML, placed by CSS with the same matrix. Effects are skipped; transitions become a crossfade.
      const base = new Map([...layers.values()].map((l) => [l, +getComputedStyle(l.el).opacity]));
      scene.classList.add("hic-off");
      if (opts.background) scene.style.background = opts.background;
      api.render = async (draw) => {
        let z = 1;
        const seen = new Map();
        const show = (l, m, a) => {
          if (seen.has(l) && a <= seen.get(l)) return;
          seen.set(l, a);
          l.el.style.transformOrigin = "0 0"; l.el.style.zIndex = z++; l.el.style.visibility = ""; l.el.style.opacity = base.get(l) * a;
          l.el.style.transform = m ? new DOMMatrix().translate(-l.x, -l.y).multiply(m).toString() : "none";
        };
        draw({ stage, supported, post() {}, draw(e, o = {}) {
          const l = find(e), m = o.matrix ? matrix(o.matrix, l, stage) : null;
          let a = o.opacity ?? 1;
          for (const [name, p = {}] of o.effects || []) {
            if (p.to && effects[name]) { const k = p.p ?? 0; show(l, m, a * (1 - k)); show(find(p.to), m, a * k); a = 0; }
            else if (name === "dissolve") a *= 1 - (p.p ?? 0);
          }
          if (a > 0) show(l, m, a);
        } });
        for (const l of layers.values()) if (!seen.has(l)) l.el.style.visibility = "hidden";
      };
      api.destroy = () => { mounts.delete(api); scene.classList.remove("hic-off"); for (const l of layers.values()) l.css === null ? l.el.removeAttribute("style") : l.el.setAttribute("style", l.css); };
      return api;
    }

    const canvas = document.createElement("canvas");
    api.canvas = canvas;
    canvas.setAttribute("content", "drawable");
    canvas.className = "hic-canvas";
    canvas.style.cssText = `position:absolute;left:0;top:0;width:${stage.w}px;height:${stage.h}px;display:block;` + (opts.style || "");
    // 2x by default: tilted and warped type needs spare pixels, and the page downsamples it cleanly.
    let density = opts.density || Math.max(2, window.devicePixelRatio || 1);
    density = Math.min(density, 8192 / Math.max(stage.w, stage.h));
    canvas.width = Math.round(stage.w * density); canvas.height = Math.round(stage.h * density);
    for (const l of layers.values()) { l.next = document.createComment("hic"); l.el.before(l.next); }
    scene.append(canvas);
    for (const l of layers.values()) {
      l.el.setAttribute("drawable", "");
      move(canvas, l.el);
      // Percentage sizes can resolve differently in here; keep the size CSS gave it.
      if (l.el.offsetWidth !== l.w) l.el.style.width = l.w + "px";
      if (l.el.offsetHeight !== l.h) l.el.style.height = l.h + "px";
      warnImages(l.el);
    }
    const r = createGL(canvas, density);
    let last = null, waiting = [], dead = false;

    function upload(l) {
      const s = canvas.getElementImageDefaultSize(l.el), w = Math.max(1, Math.ceil(s.width)), h = Math.max(1, Math.ceil(s.height));
      l.w = l.el.offsetWidth; l.h = l.el.offsetHeight;
      if (!l.tex || l.tex.w !== w || l.tex.h !== h) { r.free(l.tex); l.tex = r.texture(w, h); }
      r.upload(l.tex, l.el);
      l.dirty = false;
    }
    const textureOf = (v) => { if (!v) return r.empty(); const l = find(v); if (!l.tex) upload(l); return l.tex; };

    function frame() {
      const posts = [], drawn = new Set();
      let z = 1;
      const run = (src, w, h, list) => {
        let own = null;
        for (const [name, p = {}] of list || []) { const out = r.pass(name, p, src, w, h, textureOf); if (own) r.release(own); own = src = out; }
        return src;
      };
      r.begin(opts.background);
      last({ stage, supported, gl: r.gl,
        draw(e, o = {}) {
          const l = find(e), m = matrix(o.matrix, l, stage);
          const src = run(l.tex, l.w, l.h, o.effects);
          r.toScene();
          r.plane(src, l.w, l.h, stage, o.matrix ? m : new DOMMatrix().translate(l.x, l.y), o);
          if (src !== l.tex) r.release(src);
          // Clicks, focus rings and screen readers follow the element to where it was drawn.
          // A transition hands over to the incoming layer at the halfway point.
          const at = o.matrix ? m : new DOMMatrix().translate(l.x, l.y);
          const swap = (o.effects || []).find(([, p]) => p && p.to && (p.p ?? 0) >= 0.5);
          const live = swap ? find(swap[1].to) : l;
          if ((o.opacity ?? 1) > 0.01) {
            drawn.add(live);
            canvas.updateElementGeometry(live.el, { canvasTransform: at });
            const zi = String(z++); if (live.el.style.zIndex !== zi) live.el.style.zIndex = zi;
          }
        },
        post(name, p = {}) { posts.push([name, p]); },
      });
      const flat = r.resolve();
      r.present(run(flat, stage.w, stage.h, posts));
      for (const l of layers.values()) if (!drawn.has(l)) canvas.clearElementGeometry(l.el);
    }

    function onPaint(ev) {
      if (dead) return;
      const done = waiting; waiting = [];
      try {
        for (const e of ev.changedElements || []) if (layers.has(e)) layers.get(e).dirty = true;
        for (const l of layers.values()) if (l.dirty || !l.tex) upload(l);
        if (last) frame();
        done.forEach((w) => w.resolve());
      } catch (err) { if (done.length) done.forEach((w) => w.reject(err)); else throw err; }
    }
    // Also fires by itself when a layer changes (typing, hover, a late font), so the canvas stays live.
    canvas.addEventListener("paint", onPaint);
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => { if (dead) return; r.reset(); for (const l of layers.values()) { l.tex = null; l.dirty = true; } canvas.requestPaint(); });

    // Change the DOM first, then call render. Resolves once the frame is drawn from the new DOM.
    api.render = (draw) => new Promise((resolve, reject) => { last = draw; waiting.push({ resolve, reject }); canvas.requestPaint(); });
    // Put everything back as it was.
    api.destroy = () => {
      dead = true; mounts.delete(api);
      waiting.forEach((w) => w.resolve()); waiting = [];
      for (const l of layers.values()) {
        move(l.next.parentNode, l.el, l.next); l.next.remove();
        l.el.removeAttribute("drawable");
        l.css === null ? l.el.removeAttribute("style") : l.el.setAttribute("style", l.css);
      }
      canvas.remove(); r.lose();
    };
    return api;
  }

  /* ---------------------------------------------------------------- transition
     Plays an effect that takes `to` between two stacked elements, then hands both back to the page.
     Resolves true if it ran, false if the caller should use its normal transition. */
  let running = null;
  async function transition(from, to, name, { duration = 900, params = {}, ease = (x) => (x < 0.5 ? 2 * x * x : 1 - 2 * (1 - x) * (1 - x)) } = {}) {
    if (running) running();
    if (!supported || duration < 50 || !effects[name] || !effects[name].params.to || from === to ||
        matchMedia("(prefers-reduced-motion: reduce)").matches || document.hidden) return false;
    const parent = from.parentNode;
    const styles = [from, to].map((e) => e.getAttribute("style"));
    for (const e of [from, to]) e.style.cssText += ";visibility:visible!important;opacity:1!important;transform:none!important;transition:none!important";
    // A new canvas reaches the screen a frame late. A still copy of the outgoing element covers the gap.
    const cover = from.cloneNode(true);
    cover.style.cssText += ";z-index:9!important;pointer-events:none";
    cover.setAttribute("aria-hidden", "true"); cover.inert = true;
    from.after(cover);
    let hic;
    const restore = () => [from, to].forEach((e, i) => {
      e.style.cssText = (styles[i] || "") + ";transition:none!important";
      void e.offsetWidth;                       // settle in the final state, with no second transition
      styles[i] === null ? e.removeAttribute("style") : e.setAttribute("style", styles[i]);
    });
    try {
      from.setAttribute("data-hic-live", ""); to.setAttribute("data-hic-live", "");
      hic = mount(parent, { layers: "[data-hic-live]", style: "z-index:10;", density: Math.min(2, window.devicePixelRatio || 1) });
    } catch (e) { console.warn(e); cover.remove(); restore(); return false; } finally { from.removeAttribute("data-hic-live"); to.removeAttribute("data-hic-live"); }
    let stop = false;
    const end = () => { if (stop) return; stop = true; running = null; hic.destroy(); cover.remove(); restore(); };
    running = end;
    try {
      let t0 = null;
      while (!stop) {
        const p = t0 === null ? 0 : Math.min(1, (performance.now() - t0) / duration);
        await hic.render((g) => g.draw(from, { effects: [[name, { ...params, p: ease(p), to }]] }));
        if (t0 === null) { for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame); cover.remove(); t0 = performance.now(); }
        if (p >= 1) break;
        await new Promise(requestAnimationFrame);
      }
    } catch (e) { console.warn(e); }
    end();
    return true;
  }

  return { supported, mount, effect, effects, matrix, transition, mounts };
})();
