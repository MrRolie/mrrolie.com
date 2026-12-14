'use strict';
// Threads of Creation, a Wallpaper Engine web wallpaper, spike grade: a picture's own grain (the smoothed structure tensor of its
// brightness) carries long continuous threads that stream along each form; where a form ends they fray off into the void and fade.
// Capture mode (?shots=) is a development aid that Wallpaper Engine never sets.
(() => {
const q = new URLSearchParams(location.search);
const num = (k, d) => (q.has(k) && isFinite(+q.get(k)) ? +q.get(k) : d);
const SHOTS = q.has('shots') ? q.get('shots').split(',').map(Number) : null, still = !!SHOTS, DPROBE = still && q.has('dprobe');
if (still) addEventListener('error', (e) => { document.title = 'error ' + e.message; });
const FPS = 30;
const cv = document.getElementById('field');
const gl = cv.getContext('webgl2', { antialias: false, alpha: false, depth: false, stencil: false, premultipliedAlpha: false, preserveDrawingBuffer: false });
if (!gl) { document.title = 'error no webgl2'; return; }
if (!gl.getExtension('EXT_color_buffer_float')) { document.title = 'error needs float render targets'; return; }
const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');

// ---- the picture's reading (capture keys) ----
const SET = {
  sf: num('sf', 2), sc: num('sc', 8), sd: num('sd', 2.5), sh: num('sh', 0.8),   // the tensor's fine and coarse smoothing, the density's, and the picture's own softening (source px)
  ax: num('ax', 0.5), ay: num('ay', 0.5), zoom: num('zoom', 1),   // where the picture sits: contained, then anchored
};
const SCENE = (window.FLOW_SCENES || {})[q.get('scene') || 'his-1n2'];   // js/scenes.js
if (!SCENE) { document.title = 'error no scene ' + (q.get('scene') || 'his-1n2'); return; }
const snum = (k, d) => num(k, SCENE.look && k in SCENE.look ? SCENE.look[k] : d);   // the query, then the scene's own look, then the default
const ST = {   // the strand look
  speed: snum('speed', 40),       // source px a second at a field length of 1
  rows: snum('rows', 48),         // strands, in rows of 256
  L: snum('L', 64), every: snum('every', 4),   // history slots, and frames between two (a strand's length is L x every frames of travel)
  life: snum('life', 22), fray: snum('fray', 3), frayK: snum('frayK', 0),   // mean life (s); how long a strand lives on once off the form (s); how much faster that runs out where a drawn way slows it (0: the same)
  gain: snum('gain', 0.3), expo: snum('expo', 1), tail: snum('tail', 1.3), width: snum('width', 1),
  grow: snum('grow', 4),          // s a new strand takes to come up to full light
  sway: snum('sway', 0), swayL: snum('swayL', 260), swayP: snum('swayP', 3.5),   // a travelling sway across the flow: depth, wavelength (px), period (s)
  swayG: snum('swayG', 0.5), bornX: snum('bornX', 0), bornY: snum('bornY', 0), bornAt: snum('bornAt', 0), hp: snum('hp', 0), dnG: snum('dnG', 1),
  bodyCut: snum('bodyCut', 0), personEnd: snum('personEnd', 0), ridge: snum('ridge', 0), ridgeMulti: snum('ridgeMulti', 0), ridgeGap: snum('ridgeGap', 2),   // a gap narrower than a drawn thread merges two lanes into one; at 2 px they read apart
  outI: snum('outI', 1), wayMix: snum('wayMix', 0), starSharp: snum('starSharp', 0), starStyle: snum('starStyle', 0),   // a star: 0 a point; 1 the sparkle (a hard point at rest, lit now and then by a fast thread fragment)   // a thread ends where it crosses the body's edge; light outside what keeps full light; share of threads running against the way; stars as crisp points   // the sway on a picture's grain, as a share; the way threads on a grain set off (0,0: either), or with bornAt 1, the point (source px) they set off away from
  dots: snum('dots', 0),          // share drawn as particles (a bright head and a short tail, running faster) among the threads
  bead: snum('bead', 0), beadL: snum('beadL', 10),   // depth and spacing (history slots) of bands of light that ride along each strand, so a still form reads as streaming
  sparkN: snum('sparkN', 0), sparkR: snum('sparkR', 1.1), sparkI: snum('sparkI', 0.8),   // glints in a scene's empty areas: how many slots, their size (source px), their peak
  starI: snum('starI', 1), starTw: snum('starTw', 0.6), starDr: snum('starDr', 2),   // a picture's own stars as particles: light, twinkle depth, drift (source px)
  sparkOn: snum('sparkOn', 1.2), sparkPer: snum('sparkPer', 5),   // a glint's mean life and the mean time between one slot's glints (s)
};
const LIGHTS = q.has('light') ? q.get('light').split(';').filter(Boolean).map((s) => s.split(',').map(Number)) : SCENE.light;   // x,y,size,intensity in source px
const SPARKS = SCENE.sparks || [];   // regions x0,y0,x1,y1 in source px where glints appear

function mkRng(s) {
  return () => { s |= 0; s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const SEED = num('seed', still ? 7 : (Date.now() & 0xffffff));
const rnd = mkRng(SEED);

// ---- GL helpers ----
function sh(type, src) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; }
function prog(vs, fs) { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  const u = {}; const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
  for (let i = 0; i < n; i++) { const a = gl.getActiveUniform(p, i); u[a.name.replace(/\[0\]$/, '')] = gl.getUniformLocation(p, a.name); }
  return { p, u }; }
function tex(w, h, ifmt, filter) {
  const tx = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tx); gl.texStorage2D(gl.TEXTURE_2D, 1, ifmt, w, h);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return tx; }
function fbo(...txs) { const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
  txs.forEach((t, i) => gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0 + i, gl.TEXTURE_2D, t, 0));
  gl.drawBuffers(txs.map((_, i) => gl.COLOR_ATTACHMENT0 + i));
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('fbo incomplete');
  return fb; }
function setU(P, uni) { for (const k in uni) { const v = uni[k], l = P.u[k]; if (l === undefined || l === null) continue;
  if (typeof v === 'number') gl.uniform1f(l, v); else if (v.length === 2) gl.uniform2fv(l, v); else if (v.length === 3) gl.uniform3fv(l, v); else gl.uniform4fv(l, v); } }
const FSV = `#version 300 es
void main(){ vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2); gl_Position = vec4(p * 2. - 1., 0., 1.); }`;
const vao0 = gl.createVertexArray();

// ---- the source: brightness, the grain, where threads are born ----
function boxes(sigma) {   // three box widths whose repeated blur approximates a gaussian of this sigma
  const wI = Math.sqrt(12 * sigma * sigma / 3 + 1); let wl = Math.floor(wI); if (wl % 2 === 0) wl--; const wu = wl + 2;
  const m = Math.round((12 * sigma * sigma - 3 * wl * wl - 12 * wl - 9) / (-4 * wl - 4)); return [0, 1, 2].map((i) => (i < m ? wl : wu));
}
function blur1(s, d, w, h, r, horiz) {
  const n = horiz ? w : h, lines = horiz ? h : w, st = horiz ? 1 : w, ls = horiz ? w : 1, ia = 1 / (2 * r + 1);
  for (let l = 0; l < lines; l++) { const o = l * ls; let acc = 0;
    for (let k = -r; k <= r; k++) acc += s[o + Math.min(n - 1, Math.max(0, k)) * st];
    for (let i = 0; i < n; i++) { d[o + i * st] = acc * ia; acc += s[o + Math.min(n - 1, i + r + 1) * st] - s[o + Math.max(0, i - r) * st]; } }
}
function gauss(src, w, h, sigma) {
  const a = Float32Array.from(src); if (sigma <= 0.3) return a; const b = new Float32Array(src.length);
  for (const bw of boxes(sigma)) { const r = (bw - 1) >> 1; if (r < 1) continue; blur1(a, b, w, h, r, true); blur1(b, a, w, h, r, false); }
  return a;
}
let SRC = null;   // { w, h, fld, spn, lit, ms }
// ---- an edit layer over a grain scene, never baked in: <src>-warp.png says where each pixel reads its pictures from, <src>-light.png the light added ----
let EDIT = null;   // { w, h, d: x, y offsets in source px (two a pixel), l: light added, -1..1 }; null: every picture as drawn
async function readPx(url) { const im = new Image(); im.src = url; await im.decode(); const c2 = document.createElement('canvas'); c2.width = im.naturalWidth; c2.height = im.naturalHeight;
  const x2 = c2.getContext('2d', { willReadFrequently: true }); x2.drawImage(im, 0, 0); return { w: c2.width, h: c2.height, p: x2.getImageData(0, 0, c2.width, c2.height).data }; }
async function readLayer(url, L, k) {   // a layer's pixels, or null. With L (a development page's, holding hash(ArrayBuffer) -> hex): the bytes fetched are hashed and
  // those same bytes decoded, and L[k] says what was read: the sha-256 of them, 'none' (no file) or 'failed' (a file there that gave no pixels)
  if (!L) return readPx(url).catch(() => null);
  try { const r = await fetch(url, { cache: 'no-store' }); if (r.status === 404) { L[k] = 'none'; return null; } if (!r.ok) throw new Error(r.status);
    const buf = await r.arrayBuffer(), sha = await L.hash(buf), u = URL.createObjectURL(new Blob([buf]));
    try { const px = await readPx(u); L[k] = sha; return px; } finally { URL.revokeObjectURL(u); }
  } catch (e) { L[k] = 'failed'; return null; } }
async function loadEdit(src, L) {   // warp: an offset in 12 bits, (d + 256) * 8: red x's high 8 bits, green y's, blue their low nibbles; light: 128 + 127 * value;
  // body edit: 128 + 127 * value, red the body brush (the body and its light), green the person brush (green alone: light, and where personEnd ends threads), blue 0; a grey file (blue = red) is
  // the body brush alone; comb: 128 + 127 * a vector, red x and green y (source px, y down), its length the weight (0..1), its sense the way a combed thread runs
  const A = await readLayer(src.replace(/\.png$/, '-warp.png'), L, 'warp');
  if (!A) { if (L) { await readLayer(src.replace(/\.png$/, '-light.png'), L, 'light'); await readLayer(src.replace(/\.png$/, '-bodyedit.png'), L, 'bodyedit'); await readLayer(src.replace(/\.png$/, '-comb.png'), L, 'comb');
    for (const k of ['light', 'bodyedit', 'comb']) if (L[k] !== 'none') L[k] = 'failed'; } return null; }   // no warp, no edit: a file there is never applied
  const B = await readLayer(src.replace(/\.png$/, '-light.png'), L, 'light'), n = A.w * A.h, d = new Float32Array(2 * n), l = new Float32Array(n);
  const C = await readLayer(src.replace(/\.png$/, '-bodyedit.png'), L, 'bodyedit'), bo = C && C.w === A.w && C.h === A.h ? new Float32Array(n) : null, pe = bo && new Float32Array(n), two = bo && C.p[2] !== C.p[0];
  for (let i = 0; i < n; i++) { const b = A.p[4 * i + 2]; d[2 * i] = ((A.p[4 * i] << 4) | (b >> 4)) / 8 - 256; d[2 * i + 1] = ((A.p[4 * i + 1] << 4) | (b & 15)) / 8 - 256;
    if (B) l[i] = (B.p[4 * i] - 128) / 127; if (bo) { bo[i] = (C.p[4 * i] - 128) / 127; if (two) pe[i] = (C.p[4 * i + 1] - 128) / 127; } }
  const G = await readLayer(src.replace(/\.png$/, '-comb.png'), L, 'comb'), co = G && G.w === A.w && G.h === A.h ? new Float32Array(2 * n) : null;
  if (co) for (let i = 0; i < n; i++) { co[2 * i] = (G.p[4 * i] - 128) / 127; co[2 * i + 1] = (G.p[4 * i + 1] - 128) / 127; }
  if (L) { if (C && !bo) L.bodyedit = 'failed'; if (G && !co) L.comb = 'failed'; }   // read, but not applied (another size)
  return { w: A.w, h: A.h, d, l, b: bo, p: pe, c: co }; }
function combed(i) {   // the comb at pixel i: [weight 0..1, unit x, unit y], or null where there is no comb
  const c = EDIT && EDIT.c; if (!c) return null; const x = c[2 * i], y = c[2 * i + 1], k = Math.hypot(x, y); return k > 0.004 ? [Math.min(1, k), x / k, y / k] : null; }
function edited(px, w, h, mode) {   // RGBA bytes read through the warp (bilinear); mode 1 adds the light, mode 2 turns a way's vector (red, green) with the warp,
  // mode 4 adds the body edit to a body mask: the body brush to red (the body) and green (full light), the person brush to green
  const E = EDIT; if (!E || E.w !== w || E.h !== h) return px;
  const o = new Uint8ClampedArray(px.length), d = E.d;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x;
    const sx = Math.min(w - 1.001, Math.max(0, x + d[2 * i])), sy = Math.min(h - 1.001, Math.max(0, y + d[2 * i + 1])), x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
    const j = 4 * (y0 * w + x0), k = j + 4 * w;
    for (let c = 0; c < 4; c++) o[4 * i + c] = (px[j + c] * (1 - fx) + px[j + 4 + c] * fx) * (1 - fy) + (px[k + c] * (1 - fx) + px[k + 4 + c] * fx) * fy;
    if (mode === 1 && E.l[i]) { const a = 255 * E.l[i]; o[4 * i] += a; o[4 * i + 1] += a; o[4 * i + 2] += a; }
    if (mode === 4 && E.b && (E.b[i] || E.p[i])) { o[4 * i] += 255 * E.b[i]; o[4 * i + 1] += 255 * (E.b[i] + E.p[i]); }
    if (mode === 2) {   // the way there, pushed forward by the warp: the inverse of its Jacobian, the vector's length kept
      const xa = Math.max(0, x - 1), xb = Math.min(w - 1, x + 1), ya = Math.max(0, y - 1), yb = Math.min(h - 1, y + 1);
      const a = 1 + (d[2 * (y * w + xb)] - d[2 * (y * w + xa)]) / (xb - xa), b = (d[2 * (yb * w + x)] - d[2 * (ya * w + x)]) / (yb - ya);
      const c = (d[2 * (y * w + xb) + 1] - d[2 * (y * w + xa) + 1]) / (xb - xa), e = 1 + (d[2 * (yb * w + x) + 1] - d[2 * (ya * w + x) + 1]) / (yb - ya), det = a * e - b * c;
      const vx = o[4 * i] / 127.5 - 1, vy = o[4 * i + 1] / 127.5 - 1, m = Math.hypot(vx, vy);
      if ((a !== 1 || b || c || e !== 1) && det > 0 && m > 0.02) { const ux = (e * vx - b * vy) / det, uy = (a * vy - c * vx) / det, um = Math.hypot(ux, uy) || 1;
        o[4 * i] = (ux * m / um + 1) * 127.5; o[4 * i + 1] = (uy * m / um + 1) * 127.5; }
      const cb = E.c && combed(i);   // combed: the way turns to the comb's direction and sense, by its weight
      if (cb) { const wx = o[4 * i] / 127.5 - 1, wy = o[4 * i + 1] / 127.5 - 1, wm = Math.max(Math.hypot(wx, wy), 0.9), k = cb[0];
        o[4 * i] = ((1 - k) * wx + k * wm * cb[1] + 1) * 127.5; o[4 * i + 1] = ((1 - k) * wy + k * wm * cb[2] + 1) * 127.5; } } }
  return o; }
async function loadSource(url) {
  const t0 = performance.now();
  const img = new Image(); img.src = url; await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight, c2 = document.createElement('canvas'); c2.width = w; c2.height = h;
  const x2 = c2.getContext('2d', { willReadFrequently: true }); x2.drawImage(img, 0, 0); const px = edited(x2.getImageData(0, 0, w, h).data, w, h, 1);
  const n = w * h, L = new Float32Array(n); let lit = 0;
  for (let i = 0; i < n; i++) { L[i] = (0.2126 * px[4 * i] + 0.7152 * px[4 * i + 1] + 0.0722 * px[4 * i + 2]) / 255; lit += L[i]; }
  // the structure tensor at two scales; the grain is its minor axis, kept in doubled-angle form so it blurs and filters
  const Ls = gauss(L, w, h, 0.8), jxx = new Float32Array(n), jxy = new Float32Array(n), jyy = new Float32Array(n);
  if (ST.hp > 0) { const Lb = gauss(L, w, h, ST.hp); for (let i = 0; i < n; i++) Ls[i] -= Lb[i]; }   // a picture of threads: its broad shading's edges never steer the grain
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x;
    const gx = (Ls[y * w + Math.min(w - 1, x + 1)] - Ls[y * w + Math.max(0, x - 1)]) * 0.5, gy = (Ls[Math.min(h - 1, y + 1) * w + x] - Ls[Math.max(0, y - 1) * w + x]) * 0.5;
    jxx[i] = gx * gx; jxy[i] = gx * gy; jyy[i] = gy * gy; }
  const tens = (s) => [gauss(jxx, w, h, s), gauss(jxy, w, h, s), gauss(jyy, w, h, s)];
  const [fx, fxy, fy] = tens(SET.sf), [cx, cxy, cy] = tens(SET.sc);
  let trMax = 0; for (let i = 0; i < n; i++) trMax = Math.max(trMax, cx[i] + cy[i]);
  const eps = 1e-3 * trMax + 1e-9;
  const D = gauss(L, w, h, SET.sd), sorted = D.filter((v) => v > 1e-3).sort(), dRef = sorted.length ? sorted[Math.floor(sorted.length * 0.995)] : 1;
  const fld = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) {
    const a = -(fx[i] - fy[i]) / (fx[i] + fy[i] + eps), b = -2 * fxy[i] / (fx[i] + fy[i] + eps);
    const ac = -(cx[i] - cy[i]) / (cx[i] + cy[i] + eps), bc = -2 * cxy[i] / (cx[i] + cy[i] + eps);
    fld[4 * i] = Math.min(1.5, ST.dnG === 1 ? D[i] / dRef : Math.pow(D[i] / dRef, ST.dnG)); fld[4 * i + 1] = a + 0.6 * ac; fld[4 * i + 2] = b + 0.6 * bc;   // dnG < 1: a faint thin thread counts as more of a form (lives on, shines nearer the body's light)
  }
  if (EDIT && EDIT.c && EDIT.w === w && EDIT.h === h) for (let i = 0; i < n; i++) { const cb = combed(i); if (!cb) continue;   // combed: the grain (doubled angle) turns to the comb's axis by its weight
    const k = cb[0], f1 = fld[4 * i + 1], f2 = fld[4 * i + 2], m = Math.max(Math.hypot(f1, f2), 0.8), c2 = cb[1] * cb[1] - cb[2] * cb[2], s2 = 2 * cb[1] * cb[2];
    fld[4 * i + 1] = (1 - k) * f1 + k * m * c2; fld[4 * i + 2] = (1 - k) * f2 + k * m * s2; }
  // births: 65536 points drawn in proportion to the (lightly smoothed) brightness
  let BL = L;   // a scene may name where its threads are born (its 'birth' picture), apart from where they shine
  if (!q.has('src') && SCENE.birth) { const bi = new Image(); bi.src = SCENE.birth; await bi.decode(); const c3 = document.createElement('canvas'); c3.width = w; c3.height = h;
    const x3 = c3.getContext('2d', { willReadFrequently: true }); x3.drawImage(bi, 0, 0, w, h); const bp = edited(x3.getImageData(0, 0, w, h).data, w, h, 1); BL = new Float32Array(n); for (let i = 0; i < n; i++) BL[i] = bp[4 * i] / 255; }
  const S = gauss(BL, w, h, 1.0), cdf = new Float64Array(n); let acc = 0; for (let i = 0; i < n; i++) { acc += S[i]; cdf[i] = acc; }
  const M = 65536, spn = new Float32Array(M * 4);
  for (let k = 0; k < M; k++) { const u = (k + rnd()) / M * acc; let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
    spn[4 * k] = (lo % w) + rnd(); spn[4 * k + 1] = Math.floor(lo / w) + rnd(); }
  for (let k = M - 1; k > 0; k--) { const j = Math.floor(rnd() * (k + 1)); for (let c = 0; c < 4; c++) { const t = spn[4 * k + c]; spn[4 * k + c] = spn[4 * j + c]; spn[4 * j + c] = t; } }
  const fT = tex(w, h, gl.RGBA16F, gl.LINEAR); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, fld);
  const hT = tex(w, h, gl.R16F, gl.LINEAR); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.FLOAT, gauss(L, w, h, SET.sh));   // the picture itself, barely softened: where a stroke may shine
  const sT = tex(256, 256, gl.RGBA32F, gl.NEAREST); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 256, gl.RGBA, gl.FLOAT, spn);
  return { w, h, fT, sT, hT, lit, ms: Math.round(performance.now() - t0) };
}

const PW = 256;
let ND = 0, NS = 0, PH = 0, ps = null, pi = 0;
let simT = num('t0', 0), frames = 0;
let W = 0, H = 0;
function resize() {
  const dpr = still ? 1 : Math.min(devicePixelRatio || 1, 2);
  const w = still ? num('w', 1280) : Math.round(innerWidth * dpr), h = still ? num('h', 720) : Math.round(innerHeight * dpr);
  if (w === W && h === H) return; W = cv.width = w; H = cv.height = h;
}
function place() {   // the picture contained in the screen, then anchored (ax, ay); a host page's view (FLOW_HOOK.view: zoom z, then shift tx, ty in canvas px) on top
  const s = Math.min(W / SRC.w, H / SRC.h) * SET.zoom, off = [SET.ax * (W - s * SRC.w), SET.ay * (H - s * SRC.h)], V = window.FLOW_HOOK && window.FLOW_HOOK.view;
  return V && V.z !== 1 ? { s: s * V.z, off: [off[0] * V.z + V.tx, off[1] * V.z + V.ty] } : { s, off };
}
function frame(dt, show) { frames += dt; simT += dt / FPS; sStep(Math.max(1, Math.round(dt))); if (show) sDraw(); }


// ======================================================================================================================
// Strands
async function loadField(url, solidUrl) {   // the scene: red, green = the flow (0.5 is zero), blue = the light; births in proportion to the light
  const img = new Image(); img.src = url; await img.decode();
  const w = img.naturalWidth, h = img.naturalHeight, c2 = document.createElement('canvas'); c2.width = w; c2.height = h;
  const x2 = c2.getContext('2d', { willReadFrequently: true }); x2.drawImage(img, 0, 0); const px = x2.getImageData(0, 0, w, h).data;
  const n = w * h, fld = new Float32Array(n * 4), cdf = new Float64Array(n); let acc = 0;
  for (let i = 0; i < n; i++) { const d = px[4 * i + 2] / 255; fld[4 * i] = d; fld[4 * i + 1] = px[4 * i] / 127.5 - 1; fld[4 * i + 2] = px[4 * i + 1] / 127.5 - 1; acc += d * d; cdf[i] = acc; }
  const M = 65536, spn = new Float32Array(M * 4);
  for (let k = 0; k < M; k++) { const u = (k + rnd()) / M * acc; let lo = 0, hi = n - 1;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (cdf[mid] < u) lo = mid + 1; else hi = mid; }
    spn[4 * k] = (lo % w) + rnd(); spn[4 * k + 1] = Math.floor(lo / w) + rnd(); }
  for (let k = M - 1; k > 0; k--) { const j = Math.floor(rnd() * (k + 1)); for (let c = 0; c < 2; c++) { const t = spn[4 * k + c]; spn[4 * k + c] = spn[4 * j + c]; spn[4 * j + c] = t; } }
  const fT = tex(w, h, gl.RGBA16F, gl.LINEAR); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, fld);
  const sT = tex(256, 256, gl.RGBA32F, gl.NEAREST); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 256, 256, gl.RGBA, gl.FLOAT, spn);
  return { w, h, fT, sT, soT: solidUrl ? await loadSolid(solidUrl, w, h) : null, lit: acc, ms: 0 };
}
async function loadWay(url, w, h, ed = 2) {   // a scene's way along its grain: red, green = the way a thread runs there (0.5 none), so a loop has one sense
  const im = new Image(); im.src = url; await im.decode(); const c2 = document.createElement('canvas'); c2.width = w; c2.height = h;
  const x2 = c2.getContext('2d', { willReadFrequently: true }); x2.drawImage(im, 0, 0, w, h);
  const t = tex(w, h, gl.RGBA8, gl.LINEAR); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, edited(x2.getImageData(0, 0, w, h).data, w, h, ed)); return t;
}
async function loadSolid(url, w, h) {   // what is drawn solid over the strands (a figure, a moon), grey
  const im = new Image(); im.src = url; await im.decode(); const c2 = document.createElement('canvas'); c2.width = w; c2.height = h;
  const x2 = c2.getContext('2d', { willReadFrequently: true }); x2.drawImage(im, 0, 0, w, h);
  const sp = edited(x2.getImageData(0, 0, w, h).data, w, h, 0), n = w * h, so = new Uint8Array(n); for (let i = 0; i < n; i++) so[i] = sp[4 * i];
  const t = tex(w, h, gl.R8, gl.LINEAR); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RED, gl.UNSIGNED_BYTE, so); return t;
}
const SCOM = `
uint hsh(uint x){ x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float r01(inout uint s){ s = hsh(s); return float(s >> 8) / 16777216.; }
uniform sampler2D FLD; uniform vec2 srcSz;
vec4 fld(vec2 p){ return texture(FLD, p / srcSz); }
float seedR(float seed, uint k){ uint s = uint(seed * 16777216.) * 747796405u + k * 2891336453u; return r01(s); }
`;
const sSimProg = prog(FSV, `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D SA, SB, SPN, WAY, BODY, PIC; uniform float hasWay, hasBody, bodyCut, wayMix, personEnd, ridge, ridgeMulti, ridgeGap, why; float wsg = 1.; uniform float dt, salt, speed, lifeM, fray, frayK, init, grainM, dots, tsim, sway, swayL, swayP, swayG; uniform vec2 born; uniform float bornAt;
layout(location = 0) out vec4 oA; layout(location = 1) out vec4 oB;
${SCOM}
bool inT(vec2 p){ vec4 b = texture(BODY, p / srcSz); return personEnd > .5 && hasBody > .5 && b.b > .05 && b.g > .5 && b.r <= .5; }   // the person, where the palm's stream ends: kept light (the person edit included) in the person's zone (blue), off the deity's cut
vec2 vel(vec2 p, vec2 prev){   // the flow at p: a scene's own vector, or a grey picture's grain, its way kept from the last step
  vec2 f = fld(p).yz; bool gr = grainM > .5;
  if (sway > 0. && !gr) {   // a slow sway shared by every thread at a place: the paths themselves move, so the flow reads as moving
    float ph = 6.2832 * (dot(p, normalize(f + 1e-6)) / swayL - tsim / swayP) + 1.3 * sin(p.x * .004 + p.y * .003 + tsim * .21);
    f += sway * vec2(-f.y, f.x) * sin(ph); }
  if (!gr) return f;
  float a = .5 * atan(f.y, f.x + 1e-12), m = .45 + .55 * clamp(length(f) / 1.2, 0., 1.); vec2 d = vec2(cos(a), sin(a));
  d = dot(d, prev) < 0. ? -d : d;
  float calm = 0.;
  if (inT(p)) { if (abs(d.y) > .35) d = d.y < 0. ? -d : d; }   // in the person every thread runs down its grain, toward the feet (no mix; where the grain lies level, as over the head, it keeps its sense)
  else if (hasWay > .5) { vec4 W4 = texture(WAY, p / srcSz); vec2 wv = W4.rg * 2. - 1.; if (length(wv) > .25 && (wayMix <= 0. || abs(dot(d, normalize(wv))) > .35)) d = dot(d, wv * wsg) < 0. ? -d : d;   // (where the grain runs across the way, a thread keeps its own sense, so it never turns back and forth in place)
    if (W4.b > .01 && length(wv) > .05) { d = normalize(mix(d, normalize(wv), W4.b)); m = mix(m, 1., W4.b); }   // blue: where the way is the flow itself
    m *= W4.a; calm = frayK > 0. ? smoothstep(.97, .93, W4.a) * W4.b : 0.; }   // alpha: its pace there (a picture without alpha reads 1); with frayK, a pace just under 1 in a blue way marks a drawn form: no sway there
  if (sway > 0.) { float ph = 6.2832 * (dot(p, d) / swayL - tsim / swayP) + 1.3 * sin(p.x * .004 + p.y * .003 + tsim * .21); d += swayG * sway * (1. - calm) * vec2(-d.y, d.x) * sin(ph); }
  return d * m; }
float lnH(vec2 i){ uvec2 u = uvec2(ivec2(i) + 4096); uint h = u.x * 73856093u ^ u.y * 19349663u ^ 0x5bd1e995u; return r01(h); }
float lnN(vec2 x){ vec2 i = floor(x), f = x - i; f = f * f * (3. - 2. * f); return mix(mix(lnH(i), lnH(i + vec2(1, 0)), f.x), mix(lnH(i + vec2(0, 1)), lnH(i + 1.), f.x), f.y); }   // slow value noise along a fissure, fixed in place
void main(){ ivec2 c = ivec2(gl_FragCoord.xy); vec4 A = texelFetch(SA, c, 0), B = texelFetch(SB, c, 0); wsg = seedR(B.z, 6u) < wayMix ? -1. : 1.;
  float pace = speed * (.7 + .6 * seedR(B.z, 1u)) * (seedR(B.z, 4u) < dots ? 1.6 : 1.);   // particles run faster than threads
  vec2 p = A.xy, v1 = vel(p, A.zw), v2 = vel(p + v1 * pace * dt * .5, v1); p += v2 * pace * dt;
  float calm = 0.; if (hasWay > .5 && frayK > 0.) { vec4 W4 = texture(WAY, p / srcSz); calm = smoothstep(.97, .93, W4.a) * W4.b; }   // a drawn form (see vel): its edge must stay sharp
  float dn = fld(p).x, age = B.x + dt, vt = dn < .04 ? B.w + dt * (1. + frayK * calm) : max(0., B.w - 2. * dt);
  bool held = B.w < 0.;   // a strand that met an edge or another head-on stays where it stopped and fades out (its off-form time holds -1)
  if (held) { p = A.xy; v2 = A.zw; vt = B.w; }
  if (!held && ridge > 0. && hasBody > .5) { vec4 bb = texture(BODY, p / srcSz);   // outside the body, a thread keeps to its line's ridge (the picture's own centre line, across its heading), so a hairline stays one thread
    if (bb.g < .5 && bb.r <= .5) { vec2 nn = vec2(-v2.y, v2.x) / max(length(v2), 1e-6);
      float u = lnN(p / 70.), nl = u < ridgeMulti * .5 ? 3. : u < ridgeMulti ? 2. : 1., off = (floor(seedR(B.z, 7u) * nl) - .5 * (nl - 1.)) * ridgeGap;   // where the noise says so a fissure carries 2 or 3 crisp threads side by side, each strand keeping its own lane ridgeGap px apart
      vec2 q = p - nn * off; float h0 = texture(PIC, q / srcSz).r, hp = texture(PIC, (q + nn) / srcSz).r, hm = texture(PIC, (q - nn) / srcSz).r, g = .5 * (hp - hm), cv = hp + hm - 2. * h0;   // the ridge is found from the lane's own point on it
      vec2 pr = p + nn * ridge * (cv < -1e-5 ? clamp(-g / cv, -1., 1.) : sign(g) * step(1e-4, abs(g))); vec4 br = texture(BODY, pr / srcSz);   // a Newton step to the brightness peak across the line (at most 1 px a step)
      if (br.g < .5 && br.r <= .5) p = pr; } }   // never into the body or the kept light: a thread pulled across their edge would end there, and its rebirth would shift the body's share
  bool bcut = !held && hasBody > .5 && bodyCut > .5 && (texture(BODY, A.xy / srcSz).r > .5) != (texture(BODY, p / srcSz).r > .5), pcut = !held && inT(A.xy) != inT(p);
  bool cross = bcut   // the body is its own: a thread that crosses its edge ends
    || pcut;   // and so is the person, its stream's end: nothing leaves it, nothing enters
  bool turned = !held && hasWay > .5 && wayMix > 0. && dot(v2, A.zw) < 0.;   // where two senses meet head-on, a thread ends there rather than turning back in place
  bool stall = !held && length(v2) < .01, stop = init < .5 && age <= B.y && (cross || turned || stall);
  if (stop) { p = A.xy; v2 = A.zw; B.y = min(B.y, age + 1.2); vt = -1.; }   // it never vanishes in one frame: no step past the edge, and it fades out over 1.2 s, as an age death does
  bool dead = init > .5 || age > B.y || vt > fray || any(lessThan(p, vec2(-60.))) || any(greaterThan(p, srcSz + 60.));
  if (why > .5) { oA = vec4(stop ? 10. + (bcut ? 3. : pcut ? 4. : turned ? 5. : 6.) : !dead ? 0. : init > .5 ? 8. : age > B.y ? 1. : vt > fray ? 2. : 7., 0., 0., 0.); oB = vec4(0.); return; }   // a check (capture only): why a strand dies this step (10 + a cause: it stopped)
  if (dead) { uint s = hsh(uint(c.x) * 1973u + uint(c.y) * 9277u + uint(salt * 1e6) * 26699u) | 1u;
    int k = int(r01(s) * 65536.); p = texelFetch(SPN, ivec2(k & 255, k >> 8), 0).xy + (vec2(r01(s), r01(s)) - .5) * 2.;
    B.z = r01(s); wsg = seedR(B.z, 6u) < wayMix ? -1. : 1.; B.y = lifeM * (.5 + r01(s)); age = init > .5 ? r01(s) * B.y : 0.; vt = 0.;
    float th = r01(s) * 6.2832; vec2 q = p - born, s0 = bornAt > 1.5 ? vec2(-q.y, q.x) : bornAt > .5 ? q : length(born) > 0. ? born : vec2(cos(th), sin(th));
    if (hasWay > .5 && wayMix > 0.) { vec2 w0 = texture(WAY, p / srcSz).rg * 2. - 1.; if (length(w0) > .25) s0 = w0 * wsg; }   // born on a way, a thread sets off its way (or, mixed, against it)
    if (inT(p)) s0 = vec2(0., 1.);   // born in the person, it sets off toward the feet
    v2 = vel(p, s0); }   // a picture's grain: every thread sets off the scene's way, away from its point (bornAt 1), or round it (2: clockwise in source px, y down, which shows anticlockwise on screen: measured by block matching, 2026-12-09)
  oA = vec4(p, v2); oB = vec4(age, B.y, B.z, vt); }`);
// every few frames each strand's head is written into its history ring: position, its light there, and its age
const sRecProg = prog(FSV, `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D SA, SB; uniform float slotX, fray;
out vec4 o;
${SCOM}
void main(){ ivec2 c = ivec2(gl_FragCoord.xy) - ivec2(int(slotX), 0); vec4 A = texelFetch(SA, c, 0), B = texelFetch(SB, c, 0);
  float dn = fld(A.xy).x, I = (.3 + .7 * smoothstep(0., .6, dn)) * exp(-max(B.w, 0.) / (fray * .4));
  o = vec4(A.xy, I, B.x); }`);
const sDrawProg = prog(`#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D SA, SB, HIS, BODY; uniform vec2 res, off; uniform float scl, hw, L, every, phase, headSlot, gain, tailP, fray, grow, bead, beadL, dots, hasBody, outI, personEnd, feetY;
out float vd, vI;
${SCOM}
bool inT(vec2 p){ vec4 b = texture(BODY, p / srcSz); return personEnd > .5 && hasBody > .5 && b.b > .05 && b.g > .5 && b.r <= .5; }   // the person (as in the sim)
vec2 at(int k, vec2 head, ivec2 c, out float I){   // k = 0: the live head; k >= 1: history slots back from the newest
  if (k == 0) { I = -1.; return head; }
  int sl = (int(headSlot) - (k - 1) + int(L) * 4) % int(L); vec4 h = texelFetch(HIS, ivec2(sl * ${PW} + c.x, c.y), 0); I = h.z; return h.xy; }
void main(){ int inst = gl_InstanceID; ivec2 c = ivec2(inst % ${PW}, inst / ${PW});
  int k = gl_VertexID >> 1; float side = float(gl_VertexID & 1) * 2. - 1.;
  vec4 A = texelFetch(SA, c, 0), B = texelFetch(SB, c, 0);
  int nrec = int(floor(B.x * 30. / every + 1e-3));   // history slots written in this life
  int kk = min(k, nrec), ka = max(kk - 1, 0), kb = min(kk + 1, nrec);
  float I, Ia, Ib; vec2 P = at(kk, A.xy, c, I), Pa = at(ka, A.xy, c, Ia), Pb = at(kb, A.xy, c, Ib);
  if (I < 0.) { float dn = fld(A.xy).x; I = (.3 + .7 * smoothstep(0., .6, dn)) * exp(-max(B.w, 0.) / (fray * .4)); }
  if (hasBody > .5) I *= mix(outI, 1., texture(BODY, P / srcSz).g);   // what is not the body, the person or the palm's threads is dimmer
  if (inT(P)) I *= .06 + .94 * smoothstep(feetY, feetY - 60., P.y);   // the stream fades out over the 60 px above the person's lowest row (its edge): it ends at the feet
  vec2 sp = off + P * scl, sa = off + Pa * scl, sb = off + Pb * scl, dv = sa - sb; float dl = length(dv);
  vec2 dir = dl > 1e-4 ? dv / dl : (length(A.zw) > 1e-4 ? normalize(A.zw) : vec2(1., 0.)), n = vec2(-dir.y, dir.x); float ext = hw + 1.;
  sp += n * side * ext; vd = side * ext;
  gl_Position = vec4(sp.x / res.x * 2. - 1., 1. - sp.y / res.y * 2., 0., 1.);
  float u = (float(k) - 1. + phase) / (L - 1.), tail = k == 0 ? 1. : pow(clamp(1. - u, 0., 1.), tailP);
  float env = smoothstep(0., grow, B.x) * smoothstep(B.y, B.y - 1.2, B.x);   // a strand comes up as it grows long, so no short piece shows
  float spark = .45 + 1.5 * pow(seedR(B.z, 2u), 5.);
  float bd = 1. - bead + bead * pow(.5 + .5 * cos(6.2832 * ((float(k) - 1. + phase) / beadL + seedR(B.z, 3u))), 3.);   // light that travels with the strand
  bool dot = seedR(B.z, 4u) < dots;   // a particle: only its head and a short bright tail
  vI = (k > nrec || (dot && k > 2)) ? 0. : (dot ? 2.2 : 1.) * gain * I * tail * env * spark * (dot ? 1. : bd) * (hw < .5 ? hw * 2. : 1.); }`, `#version 300 es
precision highp float; in float vd, vI; uniform float hw; out vec4 o;
void main(){ float cov = clamp(max(hw, .5) + .5 - abs(vd), 0., 1.); o = vec4(vI * cov, 0., 0., 1.); }`);
const sFinalProg = prog(FSV, `#version 300 es
precision highp float; uniform sampler2D hdr, SOL, VOID; uniform vec2 res, off, srcSz; uniform float expo, t, nl, scl, hasSol, hasVoid, nsp; uniform vec4 lights[4]; uniform vec4 sparks[24]; out vec4 o;
float hash(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }   // fixed, never per frame: only keeps the light's halo from banding
void main(){ vec2 fc = vec2(gl_FragCoord.x, res.y - gl_FragCoord.y); float c = texelFetch(hdr, ivec2(gl_FragCoord.xy), 0).r;
  for (int i = 0; i < 4; i++) { if (float(i) >= nl) break; vec4 l = lights[i]; float d2 = dot(fc - l.xy, fc - l.xy), s = l.z;
    c += l.w * (exp(-d2 / (2. * s * s)) + .05 * (9. * s * s) / (d2 + 9. * s * s)); }
  float v = 1. - exp(-c * expo);
  vec2 sp = (fc - off) / scl / srcSz; bool inPic = all(greaterThan(sp, vec2(0.))) && all(lessThan(sp, vec2(1.)));
  if (hasSol > .5 && inPic) v = max(v, texture(SOL, sp).r);
  for (int i = 0; i < 24; i++) { if (float(i) >= nsp) break; vec4 g = sparks[i]; float d2 = dot(fc - g.xy, fc - g.xy);
    v += g.w * (exp(-d2 / (2. * g.z * g.z)) + .12 * exp(-d2 / (18. * g.z * g.z))); }   // a glint: a small soft point, a faint halo
  if (hasVoid > .5 && inPic) v *= 1. - texture(VOID, sp).r;   // last: nothing lights the void v += (hash(gl_FragCoord.xy) - .5) / 255.;
  o = vec4(vec3(v), 1.); }`);
let SH = null, hisFb = null, hisT = null, headSlot = 0, recCount = 0, HDR = null;
function sAlloc() {
  PH = ST.rows; ND = PW * PH; NS = 0;
  ps = [0, 1].map(() => { const a = tex(PW, PH, gl.RGBA32F, gl.NEAREST), b = tex(PW, PH, gl.RGBA32F, gl.NEAREST); return { a, b, fb: fbo(a, b) }; }); pi = 0;
  hisT = tex(PW * ST.L, PH, gl.RGBA32F, gl.NEAREST); hisFb = fbo(hisT);
  sSim(0, true); for (let i = 0; i < ST.L; i++) sRecord();
}
function bindT(P, name, unit, t) { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(P.u[name], unit); }
let WHY = null;   // a check (capture only, ?dprobe=1): each step's death causes, from the same inputs as the step itself
function sSim(h, init) {
  if (DPROBE && !init) { if (!WHY) { const a = tex(PW, PH, gl.RGBA32F, gl.NEAREST), b = tex(PW, PH, gl.RGBA32F, gl.NEAREST); WHY = { a, b, fb: fbo(a, b) }; }
    sSimRun(h, init, WHY.fb, 1); }
  sSimRun(h, init, ps[1 - pi].fb, 0); pi = 1 - pi; }
function sSimRun(h, init, fb, why) {
  const src = ps[pi];
  gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.viewport(0, 0, PW, PH); gl.disable(gl.BLEND); gl.useProgram(sSimProg.p);
  bindT(sSimProg, 'SA', 0, src.a); bindT(sSimProg, 'SB', 1, src.b); bindT(sSimProg, 'FLD', 2, SRC.fT); bindT(sSimProg, 'SPN', 3, SRC.sT); bindT(sSimProg, 'WAY', 4, SRC.waT || SRC.fT); bindT(sSimProg, 'BODY', 5, SRC.boT || SRC.fT); bindT(sSimProg, 'PIC', 6, SRC.hT || SRC.fT);
  setU(sSimProg, { why, hasBody: SRC.boT ? 1 : 0, bodyCut: ST.bodyCut, personEnd: ST.personEnd, ridge: ST.ridge, ridgeMulti: ST.ridgeMulti, ridgeGap: ST.ridgeGap, wayMix: ST.wayMix, hasWay: SRC.waT ? 1 : 0, born: [ST.bornX, ST.bornY], bornAt: ST.bornAt, swayG: ST.swayG, tsim: simT, sway: ST.sway, swayL: ST.swayL, swayP: ST.swayP, dots: ST.dots, grainM: SRC.grain ? 1 : 0, dt: h, salt: rnd(), speed: ST.speed, lifeM: ST.life, fray: ST.fray, frayK: ST.frayK, init: init ? 1 : 0, srcSz: [SRC.w, SRC.h] });
  gl.bindVertexArray(vao0); gl.drawArrays(gl.TRIANGLES, 0, 3);
}
function sRecord() {
  headSlot = (headSlot + 1) % ST.L;
  gl.bindFramebuffer(gl.FRAMEBUFFER, hisFb); gl.viewport(headSlot * PW, 0, PW, PH); gl.disable(gl.BLEND); gl.useProgram(sRecProg.p);
  bindT(sRecProg, 'SA', 0, ps[pi].a); bindT(sRecProg, 'SB', 1, ps[pi].b); bindT(sRecProg, 'FLD', 2, SRC.fT);
  setU(sRecProg, { slotX: headSlot * PW, fray: ST.fray, srcSz: [SRC.w, SRC.h] });
  gl.bindVertexArray(vao0); gl.drawArrays(gl.TRIANGLES, 0, 3);
}
let sSince = 0;
function sStep(n) { for (let i = 0; i < n; i++) { sSim(1 / FPS, false); if (++sSince >= ST.every) { sSince = 0; sRecord(); } } }   // unit frames, so a strand's history slots and its age agree
function hs(a, b, c) { let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b + 0x7f4a7c15, 0xc2b2ae35) ^ Math.imul(c + 0x165667b1, 0x27d4eb2f);
  h ^= h >>> 15; h = Math.imul(h, 0x2c1b3c6d); h ^= h >>> 12; h = Math.imul(h, 0x297a2d39); h ^= h >>> 15; return (h >>> 0) / 4294967296; }
const STARS = SCENE.stars || [];   // the picture's own stars, [x, y, half-max radius, peak] in source px (the scene's own list)
let starT = null;
const starProg = prog(`#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D STR, FLD; uniform vec2 res, off, srcSz; uniform float scl, t, tw, dr, gi, sharp, sty;
out vec2 q, qs; out float pk; flat out float rr, ga; flat out uint id;
uint hs2(uint x){ x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float h01(uint i, uint k){ return float(hs2(i * 747796405u + k * 2891336453u + 1u) >> 8) / 16777216.; }
void main(){ uint i = uint(gl_InstanceID); id = i; vec4 s = texelFetch(STR, ivec2(gl_InstanceID % 64, gl_InstanceID / 64), 0);
  float sg = max(.55, s.z / 1.177);   // its own size: a Gaussian with the picture's half-max radius
  vec2 c = s.xy + (sty < .5 ? dr : 0.) * vec2(sin(6.2832 * (t * (.04 + .05 * h01(i, 1u)) + h01(i, 2u))), sin(6.2832 * (t * (.04 + .05 * h01(i, 3u)) + h01(i, 4u))));   // a slow small drift: per axis at most dr, over 11-25 s
  float w = .5 + .5 * sin(6.2832 * (t / (2.5 + 4. * h01(i, 5u)) + h01(i, 6u)));   // its own twinkle
  pk = gi * s.w * (sty > .5 ? 1. : 1. - tw * w * w); rr = max(.6, s.z);
  vec2 f = textureLod(FLD, s.xy / srcSz, 0.).yz; ga = .5 * atan(f.y, f.x + 1e-12);   // the grain where it sits
  float e = sty < .5 ? 4.5 * sg : 50.;   // the quad's half size, source px
  vec2 cn = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1)) * 2. - 1.; q = cn * e / sg; qs = cn * e;
  vec2 sp = off + (c + cn * e) * scl; gl_Position = vec4(sp.x / res.x * 2. - 1., 1. - sp.y / res.y * 2., 0., 1.); }`, `#version 300 es
precision highp float; in vec2 q, qs; in float pk; flat in float rr, ga; flat in uint id; uniform float sharp, sty, t, scl, hw, zs; out vec4 o;
uint hs2(uint x){ x ^= x >> 16; x *= 0x7feb352du; x ^= x >> 15; x *= 0x846ca68bu; x ^= x >> 16; return x; }
float h(uint k){ return float(hs2(id * 747796405u + k * 2891336453u + 1u) >> 8) / 16777216.; }
float cov(float d){ return clamp(hw + .5 - d * scl, 0., 1.); }
vec2 dirOf(float a){ return vec2(cos(a), sin(a)); }
float hk(uint k, uint j){ return float(hs2(id * 747796405u + k * 2654435761u + j * 2891336453u + 1u) >> 8) / 16777216.; }
float zipL(vec2 p, float sh, float L, vec2 dd, float R){   // a thread fragment whose head is sh px along dd from the star; brightest at the head
  float u = (sh - dot(p, dd)) / L; if (u < 0. || u > 1.) return 0.;
  return cov(abs(dot(p, vec2(-dd.y, dd.x)))) * pow(1. - u, 1.5) * (1. - smoothstep(.6 * R, R, abs(sh))); }
void main(){ float v = 0.;
  if (sty < .5) { float d2 = dot(q, q);   // a defined point at the picture's half-max radius, no halo (starSharp 0: a soft glow)
    v = sharp > .5 ? exp(-.693 * (d2 / 1.385) * (d2 / 1.385)) : exp(-.5 * d2) + .06 * exp(-d2 / 18.); }
  else {   // the sparkle: one event per slot of P s, never in sync; a fast thread fragment hits the star as its flash starts (up in one frame, held 80-200 ms, down in one)
    float d2 = dot(q, q), pt = exp(-.693 * (d2 / 1.385) * (d2 / 1.385)), b = .3 + .15 * h(110u), P = 2. + 3. * h(111u), ph = h(112u), f = 0., z = 0.;   // at rest 30-45 % of its peak: it is small, so it still reads as a star
    for (int j = -1; j <= 1; j++) { float k = floor(t / P + ph) + float(j); uint ku = uint(int(k) + 100000);
      float te = (k - ph + .2 + .6 * hk(ku, 113u)) * P, dt = t - te, D = .11 + .12 * hk(ku, 114u);
      vec2 dd = dirOf(ga) * (hk(ku, 115u) > .5 ? 1. : -1.); float vz = 2.5 * zs * (1. + .6 * hk(ku, 116u));
      f = max(f, clamp(dt / .025, 0., 1.) * clamp((D - dt) / .04, 0., 1.)); z = max(z, .55 * zipL(qs, vz * dt, 12. + 10. * hk(ku, 117u), dd, 30.)); }
    float rc = clamp(.5 + .15 * rr * scl, .6, 1.8), hard = clamp(rc + .5 - length(qs) * scl, 0., 1.);   // at rest a hard point, 1-3 px across (the biggest a little more), its edge one pixel
    v = mix(b * hard, pt, f) + z; }   // the flash swells it to the star's full size
  o = vec4(vec3(pk * min(v, 1.5)), 1.); }`);
function starDraw(P) {   // after the final pass, added on top (like the glints): the stars are the picture's, not threads
  if (!STARS.length) return;
  if (!starT) { const n = STARS.length, rows = Math.ceil(n / 64), d = new Float32Array(64 * rows * 4); STARS.forEach((st, i) => d.set(st, 4 * i));
    starT = tex(64, rows, gl.RGBA32F, gl.NEAREST); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 64, rows, gl.RGBA, gl.FLOAT, d); }
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.useProgram(starProg.p); bindT(starProg, 'STR', 0, starT);
  bindT(starProg, 'FLD', 1, SRC.fT);
  setU(starProg, { res: [W, H], off: P.off, scl: P.s, t: simT, tw: ST.starTw, dr: ST.starDr, gi: ST.starI, sharp: ST.starSharp, sty: ST.starStyle, zs: ST.speed, srcSz: [SRC.w, SRC.h], hw: 0.5 * Math.max(1, P.s) * ST.width });
  gl.bindVertexArray(vao0); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, STARS.length); gl.disable(gl.BLEND); }
function feetOf(S) {   // the person's lowest row in source px (inT in the shaders, read from the body mask as loaded: the edit included), once a scene
  if (S.feetY !== undefined) return S.feetY; S.feetY = 1e9; if (!S.boT || !ST.personEnd) return S.feetY;
  const bd = new Uint8Array(S.w * S.h * 4), fb = fbo(S.boT); gl.readPixels(0, 0, S.w, S.h, gl.RGBA, gl.UNSIGNED_BYTE, bd); gl.deleteFramebuffer(fb); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  for (let i = bd.length / 4 - 1; i >= 0; i--) if (bd[4 * i + 2] > 13 && bd[4 * i + 1] > 127 && bd[4 * i] <= 127) { S.feetY = Math.floor(i / S.w); break; }
  return S.feetY; }
function sparkList(P) {   // [x, y, size, light] on screen for each glint now; a glint rises fast, fades slowly and drifts a few px up
  const out = new Float32Array(96); let n = 0; if (!SPARKS.length || ST.sparkN <= 0) return [out, 0];
  for (let i = 0; i < ST.sparkN && n < 24; i++) {
    const on = ST.sparkOn * (0.6 + 0.8 * hs(i, 0, 1)), per = on + ST.sparkPer * (0.5 + hs(i, 0, 2)), tt = simT + per * hs(i, 0, 3);
    const c = Math.floor(tt / per), ph = (tt - c * per) / on; if (ph >= 1) continue;
    const r = SPARKS[Math.floor(hs(i, c, 4) * SPARKS.length) % SPARKS.length], x = r[0] + (r[2] - r[0]) * hs(i, c, 5), y = r[1] + (r[3] - r[1]) * hs(i, c, 6) - 5 * ph;
    const env = ph < 0.15 ? Math.sin(ph / 0.15 * Math.PI / 2) : Math.pow(Math.cos((ph - 0.15) / 0.85 * Math.PI / 2), 2);
    out.set([P.off[0] + x * P.s, P.off[1] + y * P.s, ST.sparkR * P.s, ST.sparkI * env * (0.45 + 0.55 * hs(i, c, 7))], 4 * n); n++; }
  return [out, n]; }
function sDraw() {
  if (!HDR || HDR.w !== W || HDR.h !== H) { if (HDR) { gl.deleteTexture(HDR.t); gl.deleteFramebuffer(HDR.fb); } const t = tex(W, H, gl.RGBA16F, gl.NEAREST); HDR = { t, fb: fbo(t), w: W, h: H }; }
  const P = place(), feetY = feetOf(SRC);   // (read before the draw target is bound)
  gl.bindFramebuffer(gl.FRAMEBUFFER, HDR.fb); gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.useProgram(sDrawProg.p);
  bindT(sDrawProg, 'SA', 0, ps[pi].a); bindT(sDrawProg, 'SB', 1, ps[pi].b); bindT(sDrawProg, 'HIS', 2, hisT); bindT(sDrawProg, 'FLD', 3, SRC.fT); bindT(sDrawProg, 'BODY', 4, SRC.boT || SRC.fT);
  setU(sDrawProg, { res: [W, H], off: P.off, scl: P.s, hw: 0.5 * Math.max(1, P.s) * ST.width, L: ST.L, every: ST.every, phase: sSince / ST.every, headSlot,
    gain: ST.gain, tailP: ST.tail, fray: ST.fray, grow: ST.grow, bead: ST.bead, beadL: ST.beadL, dots: ST.dots, srcSz: [SRC.w, SRC.h], hasBody: SRC.boT ? 1 : 0, outI: ST.outI, personEnd: ST.personEnd, feetY });
  gl.bindVertexArray(vao0); gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (ST.L + 1), ND);
  gl.disable(gl.BLEND);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, W, H); gl.useProgram(sFinalProg.p); bindT(sFinalProg, 'hdr', 0, HDR.t); if (SRC.soT) bindT(sFinalProg, 'SOL', 1, SRC.soT); if (SRC.voT) bindT(sFinalProg, 'VOID', 2, SRC.voT);
  const lv = new Float32Array(16); LIGHTS.slice(0, 4).forEach((l, i) => { lv.set([P.off[0] + l[0] * P.s, P.off[1] + l[1] * P.s, l[2] * P.s, l[3] * (0.85 + 0.15 * Math.sin(simT * 2 * Math.PI / 7))], 4 * i); });
  const [spv, spn_] = sparkList(P); gl.uniform4fv(sFinalProg.u.sparks, spv);
  gl.uniform4fv(sFinalProg.u.lights, lv); setU(sFinalProg, { nsp: spn_, off: P.off, scl: P.s, srcSz: [SRC.w, SRC.h], hasSol: SRC.soT ? 1 : 0, hasVoid: SRC.voT ? 1 : 0, res: [W, H], expo: ST.expo, t: (frames % 97) * 0.37, nl: Math.min(4, LIGHTS.length) });
  gl.bindVertexArray(vao0); gl.drawArrays(gl.TRIANGLES, 0, 3);
  starDraw(P);
}

// ---- Wallpaper Engine: pause, a hidden page, a lost context ----
window.wallpaperPropertyListener = window.wallpaperPropertyListener || {};
window.wallpaperPropertyListener.applyUserProperties = () => {};
let paused = false, last = 0;
window.wallpaperPropertyListener.setPaused = (p) => { paused = !!p; last = 0; };
document.addEventListener('visibilitychange', () => { paused = document.hidden; last = 0; });
cv.addEventListener('webglcontextlost', (e) => { e.preventDefault(); paused = true; });
cv.addEventListener('webglcontextrestored', () => location.reload());
function tick(tt) {
  requestAnimationFrame(tick);
  if (paused || tt - last < 1000 / FPS - 2) return;
  const dt = last ? Math.min((tt - last) / (1000 / FPS), 3) : 1; last = tt; resize(); frame(dt, true);
}

// ---- capture mode (dev only) ----
const pend = [], gpuSamples = [], tqN = { made: 0, dis: 0 };
const tBegin = () => { if (!tq || pend.length > 80) return null; const qq = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, qq); tqN.made++; return qq; };
const tEnd = (qq) => { if (qq) { gl.endQuery(tq.TIME_ELAPSED_EXT); pend.push(qq); } };
function tPoll() {
  while (pend.length) { const qq = pend[0]; if (!gl.getQueryParameter(qq, gl.QUERY_RESULT_AVAILABLE)) break;
    const dis = gl.getParameter(tq.GPU_DISJOINT_EXT), ms = gl.getQueryParameter(qq, gl.QUERY_RESULT) / 1e6; pend.shift(); gl.deleteQuery(qq);
    if (dis) tqN.dis++; else gpuSamples.push(ms); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function readScreen() {
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); const px = new Uint8Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, px);
  let sum = 0, lit = 0; for (let i = 0; i < px.length; i += 4) { sum += px[i]; if (px[i] > 40) lit++; }
  return { px, mean: +(sum / (W * H)).toFixed(3), lit: +(lit / (W * H)).toFixed(4) };
}
function dataUrl(px) {
  const c2 = document.createElement('canvas'); c2.width = W; c2.height = H; const x2 = c2.getContext('2d'), im = x2.createImageData(W, H);
  for (let y = 0; y < H; y++) im.data.set(px.subarray((H - 1 - y) * W * 4, (H - y) * W * 4), y * W * 4);
  x2.putImageData(im, 0, 0); return c2.toDataURL('image/png');
}
// a check (capture only, ?dprobe=1, over the shot frames): a strand's drawn light S = its envelope x the light of its drawn points
// (history, with the tail's taper). A death is abrupt when, the frame before, S was still >= 20 % of its peak this life (an age death
// has faded to ~0 by then). Split by cause (the why pass) and by where its head was: in the body (red as loaded, more than 6 px from its
// edge), at the edge (within 6 px), or outside. A strand that lives on but loses 80 % of S in one frame counts as 'drop'.
const DP = { n: 0 };
function dprobeStep() {
  const n = PW * ST.L, N = PW * PH;
  if (!DP.his) { Object.assign(DP, { his: new Float32Array(n * PH * 4), sa: new Float32Array(N * 4), sb: new Float32Array(N * 4), wy: new Float32Array(N * 4), S: new Float32Array(N), pk: new Float32Array(N), pos: new Float32Array(N * 2), cnt: {}, first: true });
    DP.loc = new Uint8Array(SRC.w * SRC.h);   // 0 outside, 1 edge, 2 in the body
    if (SRC.boT) { const bd = new Uint8Array(SRC.w * SRC.h * 4), fb = fbo(SRC.boT); gl.readPixels(0, 0, SRC.w, SRC.h, gl.RGBA, gl.UNSIGNED_BYTE, bd); gl.deleteFramebuffer(fb);
      const w = SRC.w, h = SRC.h, I = new Int32Array((w + 1) * (h + 1));
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) I[(y + 1) * (w + 1) + x + 1] = (bd[4 * (y * w + x)] > 127 ? 1 : 0) + I[y * (w + 1) + x + 1] + I[(y + 1) * (w + 1) + x] - I[y * (w + 1) + x];
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const x0 = Math.max(0, x - 6), x1 = Math.min(w, x + 7), y0 = Math.max(0, y - 6), y1 = Math.min(h, y + 7);
        const sm = I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0], all = (x1 - x0) * (y1 - y0);
        DP.loc[y * w + x] = sm === 0 ? 0 : sm === all ? 2 : 1; } } }
  gl.bindFramebuffer(gl.FRAMEBUFFER, hisFb); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, n, PH, gl.RGBA, gl.FLOAT, DP.his);
  gl.bindFramebuffer(gl.FRAMEBUFFER, ps[pi].fb); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, PW, PH, gl.RGBA, gl.FLOAT, DP.sa);
  gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.readPixels(0, 0, PW, PH, gl.RGBA, gl.FLOAT, DP.sb); gl.readBuffer(gl.COLOR_ATTACHMENT0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, WHY.fb); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, PW, PH, gl.RGBA, gl.FLOAT, DP.wy); gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const names = ['', 'age', 'fray', 'body cut', 'person cut', 'head-on', 'stall', 'off screen', 'init'], where = ['outside', 'edge', 'body'];
  const ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  const add = (k, l, ab) => { const e = DP.cnt[k] || (DP.cnt[k] = { outside: [0, 0], edge: [0, 0], body: [0, 0] }); e[where[l]][0]++; if (ab) e[where[l]][1]++; };
  for (let r = 0; r < PH; r++) for (let c = 0; c < PW; c++) { const j = r * PW + c, age = DP.sb[4 * j], life = DP.sb[4 * j + 1], nrec = Math.min(ST.L - 1, Math.floor(age * 30 / ST.every + 1e-3));
    let S = 0; for (let k = 1; k <= nrec; k++) { const sl = (headSlot - (k - 1) + ST.L * 4) % ST.L, u = (k - 1) / (ST.L - 1); S += DP.his[4 * (r * n + sl * PW + c) + 2] * Math.pow(Math.max(0, 1 - u), ST.tail); }
    S *= ss(0, ST.grow, age) * ss(life, life - 1.2, age);
    const cz = Math.round(DP.wy[4 * j]), px = Math.round(DP.pos[2 * j]), py = Math.round(DP.pos[2 * j + 1]), l = px >= 0 && py >= 0 && px < SRC.w && py < SRC.h ? DP.loc[py * SRC.w + px] : 0;
    if (!DP.first) {
      if (cz >= 10) { add('stop: ' + names[cz - 10], l, false); DP.pk[j] = Math.max(DP.pk[j], S); }
      else if (cz > 0) { add(names[cz], l, DP.S[j] >= .2 * DP.pk[j] && DP.pk[j] > 0); DP.pk[j] = S; }
      else { if (S < .2 * DP.S[j] && DP.S[j] >= .2 * DP.pk[j] && DP.pk[j] > 0) add('drop', l, true); DP.pk[j] = Math.max(DP.pk[j], S); } }
    else DP.pk[j] = S;
    DP.S[j] = S; DP.pos[2 * j] = DP.sa[4 * j]; DP.pos[2 * j + 1] = DP.sa[4 * j + 1]; }
  if (!DP.first) DP.n++; DP.first = false; }
async function runStill() {
  const out = [], maxF = Math.max(...SHOTS, 0), every = num('stat', 0), TL = Math.max(1, num('tl', 1));
  const REC = num('rec', 0), VW = num('vw', W), VH = num('vh', H), LABEL = q.get('label') || '';
  const recLost = [], vcv = document.createElement('canvas'); vcv.width = VW; vcv.height = VH; const vctx = vcv.getContext('2d'); vctx.imageSmoothingQuality = 'high'; let recP = 0;
  for (let i = 0; i < num('warm', 720); i++) frame(1, false);
  for (let f = 1; f <= Math.max(maxF, REC); f++) {
    for (let k = 1; k < TL; k++) frame(1, false);
    frame(1, true);
    if (DPROBE) dprobeStep();
    if (REC && f <= REC) { vctx.drawImage(cv, 0, 0, VW, VH);
      if (LABEL && f <= 150) { const a = f < 120 ? 1 : (150 - f) / 30, u = VH / 1080; vctx.font = `${Math.round(22 * u)}px system-ui, sans-serif`; vctx.fillStyle = `rgba(200,200,200,${0.75 * a})`; vctx.fillText(LABEL, 36 * u, VH - 40 * u); }
      const nm = 'r_' + String(f).padStart(5, '0') + '.png'; recP++;
      const post = (b, n) => fetch('/put/' + nm, { method: 'POST', body: b }).then((r) => { if (!r.ok) throw new Error(r.status); })
        .catch((e) => (n < 6 ? sleep(50).then(() => post(b, n + 1)) : recLost.push(nm + ':' + e.message)));
      vcv.toBlob((b) => (b ? b.arrayBuffer().then((ab) => post(ab, 0)) : Promise.resolve(recLost.push(nm))).finally(() => recP--), 'image/png'); while (recP > 6) await sleep(4); }
    const s1 = SHOTS.includes(f), s2 = every && f % every === 0;
    if (s1 || s2) { const r = readScreen(); if (s1) { const pre = document.createElement('pre'); pre.id = 'f' + f; pre.hidden = true; pre.textContent = dataUrl(r.px); document.body.appendChild(pre); }
      out.push({ f, mean: r.mean, lit: r.lit }); }
    if (f % 30 === 0) await sleep(0);
  }
  while (recP > 0) await sleep(10);
  if (REC) await fetch('/put/done', { method: 'POST', body: recLost.length ? 'lost ' + recLost.join(',') : 'ok' });
  if (tq && q.has('time')) { const nT = num('time', 240); for (let i = 0; i < nT; i++) { tPoll(); const qq = tBegin(); frame(1, true); tEnd(qq); if (i % 8 === 0) { await sleep(8); tPoll(); } }
    for (let i = 0; i < 60 && pend.length; i++) { await sleep(20); tPoll(); } }
  // a check (capture only, ?cross=dx,dy;dx,dy...): of the strands whose drawn path (this life's history and head) touches the
  // body (its red > 200 at the point moved by dx,dy source px), the share whose path also reaches outside it (red < 55): a thread
  // running on across the edge. A shifted edge is the control: the cut acts only on the real one.
  let cross = null;
  if (q.has('cross') && SRC.boT) {
    const n = PW * ST.L, his = new Float32Array(n * PH * 4), sb = new Float32Array(PW * PH * 4), sa = new Float32Array(PW * PH * 4), bd = new Uint8Array(SRC.w * SRC.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, hisFb); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, n, PH, gl.RGBA, gl.FLOAT, his);
    gl.bindFramebuffer(gl.FRAMEBUFFER, ps[pi].fb); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, PW, PH, gl.RGBA, gl.FLOAT, sa);
    gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.readPixels(0, 0, PW, PH, gl.RGBA, gl.FLOAT, sb); gl.readBuffer(gl.COLOR_ATTACHMENT0);
    const bfb = fbo(SRC.boT); gl.readPixels(0, 0, SRC.w, SRC.h, gl.RGBA, gl.UNSIGNED_BYTE, bd); gl.deleteFramebuffer(bfb);
    cross = q.get('cross').split(';').map((sh) => { const [dx, dy] = sh.split(',').map(Number); let touch = 0, both = 0;
      const red = (x, y) => { const xi = Math.round(x + dx), yi = Math.round(y + dy); return xi < 0 || yi < 0 || xi >= SRC.w || yi >= SRC.h ? 0 : bd[4 * (yi * SRC.w + xi)]; };
      for (let r = 0; r < PH; r++) for (let c = 0; c < PW; c++) { const i = r * PW + c, age = sb[4 * i], nrec = Math.min(ST.L - 1, Math.floor(age * 30 / ST.every + 1e-3));
        let inn = false, outt = false; const pts = [[sa[4 * i], sa[4 * i + 1]]];
        for (let k = 1; k <= nrec; k++) { const sl = (headSlot - (k - 1) + ST.L * 4) % ST.L, j = r * n + sl * PW + c; pts.push([his[4 * j], his[4 * j + 1]]); }
        for (const [x, y] of pts) { const v = red(x, y); if (v > 200) inn = true; else if (v < 55) outt = true; }
        if (inn) { touch++; if (outt) both++; } }
      return { dx, dy, touch, cross: both, share: +(both / Math.max(touch, 1)).toFixed(4) }; });
    if (SRC.waT) {   // and of the heads inside the body on a set way, the share running with it (the rest run against it, or across)
      const wd = new Uint8Array(SRC.w * SRC.h * 4), wfb = fbo(SRC.waT); gl.readPixels(0, 0, SRC.w, SRC.h, gl.RGBA, gl.UNSIGNED_BYTE, wd); gl.deleteFramebuffer(wfb);
      const boxes = [['all', 0, 0, SRC.w, SRC.h], ...(q.get('wbox') || '').split(';').filter(Boolean).map((t) => { const [nm, bx] = t.split(':'); return [nm, ...bx.split(',').map(Number)]; })];   // ?wbox=name:x0,y0,x1,y1;... source px
      for (const [nm, X0, Y0, X1, Y1] of boxes) {
      let on = 0, withW = 0, against = 0;
      for (let i = 0; i < PW * PH; i++) { const x = Math.round(sa[4 * i]), y = Math.round(sa[4 * i + 1]); if (x < X0 || y < Y0 || x >= X1 || y >= Y1 || x >= SRC.w || y >= SRC.h || bd[4 * (y * SRC.w + x)] < 200) continue;
        const k = 4 * (y * SRC.w + x), wx = wd[k] / 127.5 - 1, wy = wd[k + 1] / 127.5 - 1, wl = Math.hypot(wx, wy); if (wl < .25) continue;
        const vx = sa[4 * i + 2], vy = sa[4 * i + 3], vl = Math.hypot(vx, vy); if (vl < 1e-6) continue; on++; const c = (vx * wx + vy * wy) / (vl * wl);
        if (c > .2) withW++; else if (c < -.2) against++; }
      cross.push({ way: nm, heads: on, with: +(withW / Math.max(on, 1)).toFixed(4), against: +(against / Math.max(on, 1)).toFixed(4) }); } }
  }
  // a check (capture only, ?pcross=dx,dy;...): the person (kept light in its zone, off the deity's cut: inT in the shaders, read whether
  // or not personEnd is on, so before and after are measured alike). Of the strands whose path touches it (moved by dx,dy), the share whose path
  // also reaches clearly outside it (3 px clear), and the share reaching outside at or below its feet (within 25 px of its lowest row, or lower).
  let pcross = null;
  if (q.has('pcross') && SRC.boT) {
    const n = PW * ST.L, his = new Float32Array(n * PH * 4), sb = new Float32Array(PW * PH * 4), sa = new Float32Array(PW * PH * 4), bd = new Uint8Array(SRC.w * SRC.h * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, hisFb); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, n, PH, gl.RGBA, gl.FLOAT, his);
    gl.bindFramebuffer(gl.FRAMEBUFFER, ps[pi].fb); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, PW, PH, gl.RGBA, gl.FLOAT, sa);
    gl.readBuffer(gl.COLOR_ATTACHMENT1); gl.readPixels(0, 0, PW, PH, gl.RGBA, gl.FLOAT, sb); gl.readBuffer(gl.COLOR_ATTACHMENT0);
    const bfb = fbo(SRC.boT); gl.readPixels(0, 0, SRC.w, SRC.h, gl.RGBA, gl.UNSIGNED_BYTE, bd); gl.deleteFramebuffer(bfb);
    const T = new Uint8Array(SRC.w * SRC.h); let feet = 0, area = 0;
    for (let i = 0; i < T.length; i++) if (bd[4 * i + 2] > 13 && bd[4 * i + 1] > 127 && bd[4 * i] <= 127) { T[i] = 1; area++; feet = Math.max(feet, Math.floor(i / SRC.w)); }
    pcross = { area, feet, sh: q.get('pcross').split(';').map((sh) => { const [dx, dy] = sh.split(',').map(Number); let touch = 0, out = 0, below = 0;
      const t = (x, y) => { const xi = Math.round(x + dx), yi = Math.round(y + dy); return xi < 0 || yi < 0 || xi >= SRC.w || yi >= SRC.h ? 0 : T[yi * SRC.w + xi]; };
      for (let r = 0; r < PH; r++) for (let c = 0; c < PW; c++) { const i = r * PW + c, age = sb[4 * i], nrec = Math.min(ST.L - 1, Math.floor(age * 30 / ST.every + 1e-3));
        let inn = false, o = false, ob = false; const pts = [[sa[4 * i], sa[4 * i + 1]]];
        for (let k = 1; k <= nrec; k++) { const sl = (headSlot - (k - 1) + ST.L * 4) % ST.L, j = r * n + sl * PW + c; pts.push([his[4 * j], his[4 * j + 1]]); }
        for (const [x, y] of pts) { if (t(x, y)) inn = true; else if (!t(x + 3, y) && !t(x - 3, y) && !t(x, y + 3) && !t(x, y - 3)) { o = true; if (y + dy >= feet - 25) ob = true; } }
        if (inn) { touch++; if (o) out++; if (ob) below++; } }
      return { dx, dy, touch, out: +(out / Math.max(touch, 1)).toFixed(4), below: +(below / Math.max(touch, 1)).toFixed(4) }; }) };
  }
  const g = gpuSamples.slice().sort((a, b) => a - b), pc = (p) => +g[Math.min(g.length - 1, Math.floor(g.length * p))].toFixed(3), dbg = gl.getExtension('WEBGL_debug_renderer_info');
  document.title = 'ready ' + JSON.stringify({ W, H, src: { w: SRC.w, h: SRC.h, ms: SRC.ms, lit: Math.round(SRC.lit) }, nd: ND, ns: NS, place: place(),
    renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : '?', shots: out, cross, pcross, dprobe: DPROBE ? { frames: DP.n, strands: PW * PH, per10s: Object.fromEntries(Object.entries(DP.cnt).map(([k, v]) => [k, Object.fromEntries(Object.entries(v).map(([w, a]) => [w, { deaths: Math.round(a[0] * 300 / DP.n), abrupt: Math.round(a[1] * 300 / DP.n) }]))])) } : null, tq: { ...tqN, left: pend.length },
    gpuMs: g.length ? { n: g.length, p50: pc(0.5), p95: pc(0.95), max: pc(1) } : null });
}

async function loadScene() {   // a strand scene's pictures, read through the edit layer if there is one
  const url = q.get('src') || SCENE.src, solid = q.has('src') ? q.get('solid') : SCENE.solid; let S;
  if (q.has('src') ? q.has('grain') : SCENE.grain) { S = await loadSource(url); S.grain = true; S.soT = solid ? await loadSolid(solid, S.w, S.h) : null; }
  else S = await loadField(url, solid);
  S.voT = !q.has('src') && SCENE.void ? await loadSolid(SCENE.void, S.w, S.h) : null;
  S.waT = !q.has('src') && SCENE.way ? await loadWay(SCENE.way, S.w, S.h) : null;
  S.boT = !q.has('src') && SCENE.body ? await loadWay(SCENE.body, S.w, S.h, 4) : null;   // red the body, green what keeps full light (masks: read through the warp, never turned; the body edit added)
  return S; }
const HOOK = window.FLOW_HOOK;   // a development page's handle (Wallpaper Engine never sets one): the scene re-read through another edit layer
(async () => {
  try {
    resize();
    const LS = HOOK && HOOK.hash ? { hash: HOOK.hash } : null;   // a development page that hashes what it reads: the state of each layer file as read
    if (!q.has('src') && SCENE.grain) EDIT = await loadEdit(SCENE.src, LS);
    SRC = await loadScene(); sAlloc();
    if (HOOK) Object.assign(HOOK, { edit: EDIT, layers: LS, loadEdit, place, cv, px: (t, w, h, f) => { const o = f ? new Float32Array(w * h * 4) : new Uint8Array(w * h * 4), fb = fbo(t); gl.readPixels(0, 0, w, h, gl.RGBA, f ? gl.FLOAT : gl.UNSIGNED_BYTE, o); gl.deleteFramebuffer(fb); return o; },
      heads: () => { const o = new Float32Array(PW * PH * 4); gl.bindFramebuffer(gl.FRAMEBUFFER, ps[pi].fb); gl.readBuffer(gl.COLOR_ATTACHMENT0); gl.readPixels(0, 0, PW, PH, gl.RGBA, gl.FLOAT, o); gl.bindFramebuffer(gl.FRAMEBUFFER, null); return o; },   // heads: each strand's x, y and step
      load: (E) => { EDIT = E; return loadScene(); }, use: (S) => { const o = SRC; SRC = S; return o; },
      free: (S) => ['fT', 'sT', 'hT', 'soT', 'voT', 'waT', 'boT'].forEach((k) => S[k] && gl.deleteTexture(S[k])) }).ready();
    if (still) await runStill();
    else requestAnimationFrame(tick);
  } catch (e) { document.title = 'error ' + e.message + ' ' + (e.stack || '').slice(0, 400); console.error(e); }
})();
})();
