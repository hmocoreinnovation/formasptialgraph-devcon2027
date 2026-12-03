// Forma Spatial Graph signature: 30,000 real activity events (PaCMAP positions + action type only) rendered with WebGL.
// Arrival: the events fly in and settle into the 3D map, which turns slowly (drag to turn it). Scrolling the stage
// flattens it into the 2D map, then regroups the same events by action. Listens to 'stage:progress' from site.js.
(() => {
  const stage = document.querySelector('.stage[data-signature="universe"]');
  if (!stage) return;
  const canvas = stage.querySelector('canvas.sig');
  const gl = canvas && (canvas.getContext('webgl', { antialias: true, alpha: false, premultipliedAlpha: true }) || null);
  if (!gl) { stage.classList.add('no-sig'); return; }
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const COLORS = ['#FFFF00', '#F4F4F4', '#FF7A45', '#3DD6F5', '#A390FF', '#5CE27A', '#FF4D8D', '#FFB800', '#6E6E6E'];
  const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const nice = (s) => (s === 'Other actions' ? s : s.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()));

  const VS = `
    attribute vec2 a_p2; attribute vec3 a_p3; attribute vec2 a_cl; attribute vec3 a_from; attribute vec3 a_col; attribute float a_seed;
    uniform float u_intro, u_m3, u_mg, u_yaw, u_pitch, u_aspect, u_zoom, u_size, u_time, u_ox, u_oy;
    varying vec3 v_col; varying float v_a;
    void main() {
      float t = clamp((u_intro - a_seed * 0.45) / 0.55, 0.0, 1.0); t = 1.0 - pow(1.0 - t, 3.0);
      vec3 p = mix(mix(vec3(a_p2, 0.0), a_p3, u_m3), vec3(a_cl, 0.0), u_mg);
      p.xy += 0.004 * vec2(sin(u_time * 0.7 + a_seed * 41.0), cos(u_time * 0.6 + a_seed * 37.0)) * (1.0 - u_mg);
      p = mix(a_from, p, t);
      float cy = cos(u_yaw), sy = sin(u_yaw); p = vec3(cy * p.x + sy * p.z, p.y, -sy * p.x + cy * p.z);
      float cp = cos(u_pitch), sp = sin(u_pitch); p = vec3(p.x, cp * p.y - sp * p.z, sp * p.y + cp * p.z);
      float persp = 2.1 / (2.1 - p.z);   // strong perspective: near events large and bright, far ones small and dim
      vec2 s = p.xy * persp * u_zoom; s.x /= u_aspect;
      gl_Position = vec4(s.x + u_ox, s.y + u_oy, 0.0, 1.0);
      gl_PointSize = u_size * persp;
      v_col = a_col;
      v_a = mix(0.22, 0.86, t) * clamp(0.15 + 0.8 * persp * persp, 0.18, 1.35);
    }`;
  const FS = `
    precision mediump float; varying vec3 v_col; varying float v_a;
    void main() { vec2 c = gl_PointCoord * 2.0 - 1.0; float d = dot(c, c); if (d > 1.0) discard; float a = v_a * (1.0 - d * 0.55); gl_FragColor = vec4(v_col * a, a); }`;
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { stage.classList.add('no-sig'); return; }
  gl.useProgram(prog);
  const U = (n) => gl.getUniformLocation(prog, n);
  const u = Object.fromEntries(['u_intro', 'u_m3', 'u_mg', 'u_yaw', 'u_pitch', 'u_aspect', 'u_zoom', 'u_size', 'u_time', 'u_ox', 'u_oy'].map((n) => [n, U(n)]));
  const attr = (name, data, size) => {
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    const l = gl.getAttribLocation(prog, name); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, size, gl.FLOAT, false, 0, 0);
  };

  const base = stage.dataset.src || 'media/';
  let N = 0, centers = [], groups = [];
  let state = { p: stage.stageProgress || 0, intro: still ? 1 : 0, yaw: 0.6, drag: 0, visible: true, ready: false, paused: still, clock: 0 };

  Promise.all([fetch(base + 'universe.json').then((r) => r.json()), fetch(base + 'universe.bin').then((r) => r.arrayBuffer())]).then(([meta, buf]) => {
    N = meta.count; groups = meta.groups;
    const a2 = new Int16Array(buf, 0, N * 2), a3 = new Int16Array(buf, N * 4, N * 3), g = new Uint8Array(buf, N * 10, N);
    const p2 = new Float32Array(N * 2), p3 = new Float32Array(N * 3), cl = new Float32Array(N * 2), from = new Float32Array(N * 3), col = new Float32Array(N * 3), seed = new Float32Array(N);
    // cluster layout: the largest action in the middle, the others on a ring; each cluster keeps the map's shape
    const order = groups.map((x, i) => i).sort((a, b) => groups[b].share - groups[a].share);
    centers = groups.map(() => [0, 0, 0]);
    order.forEach((gi, k) => {
      const r = 0.07 + 0.36 * Math.sqrt(groups[gi].share);
      if (k === 0) centers[gi] = [0, 0.02, r];
      else { const a = -Math.PI / 2 + ((k - 1) / (order.length - 1)) * Math.PI * 2; centers[gi] = [Math.cos(a) * 0.78, Math.sin(a) * 0.72, r]; }
    });
    const pal = COLORS.map(hex);
    for (let i = 0; i < N; i++) {
      p2[i * 2] = a2[i * 2] / 32767; p2[i * 2 + 1] = a2[i * 2 + 1] / 32767;
      for (let k = 0; k < 3; k++) p3[i * 3 + k] = a3[i * 3 + k] / 32767;
      const c = centers[g[i]];
      cl[i * 2] = c[0] + p2[i * 2] * c[2]; cl[i * 2 + 1] = c[1] + p2[i * 2 + 1] * c[2];
      const th = Math.random() * Math.PI * 2, ph = Math.acos(2 * Math.random() - 1), rr = 1.05 + Math.random() * 0.75;   // start on screen: the first frame already shows the events
      from[i * 3] = Math.sin(ph) * Math.cos(th) * rr; from[i * 3 + 1] = Math.sin(ph) * Math.sin(th) * rr; from[i * 3 + 2] = Math.cos(ph) * rr * 0.4;
      col.set(pal[Math.min(g[i], pal.length - 1)], i * 3);
      seed[i] = Math.random();
    }
    attr('a_p2', p2, 2); attr('a_p3', p3, 3); attr('a_cl', cl, 2); attr('a_from', from, 3); attr('a_col', col, 3); attr('a_seed', seed, 1);
    buildLabels();
    state.ready = true;
    stage.classList.add('sig-ready');
    kick();   // reduced motion starts paused: draw the first frame now
  }).catch(() => stage.classList.add('no-sig'));

  // labels for the grouped view
  const labelBox = stage.querySelector('.stage-labels');
  function buildLabels() {
    if (!labelBox) return;
    labelBox.replaceChildren();
    groups.forEach((x, i) => {
      const el = document.createElement('span');
      el.className = 'sig-label';
      el.style.setProperty('--c', COLORS[Math.min(i, COLORS.length - 1)]);
      el.textContent = `${nice(x.label)} · ${Math.round(x.share * 100)}%`;
      labelBox.appendChild(el);
    });
  }

  // drag to turn (horizontal only, so phones still scroll vertically)
  let dragging = null;
  canvas.addEventListener('pointerdown', (e) => { dragging = { x: e.clientX, d: state.drag }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (dragging) state.drag = dragging.d + (e.clientX - dragging.x) * 0.006; });
  const end = () => { dragging = null; };
  canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);

  stage.addEventListener('stage:progress', (e) => { state.p = e.detail; kick(); });
  stage.addEventListener('stage:pause', (e) => { state.paused = e.detail; kick(); });
  new IntersectionObserver((es) => { state.visible = es[0].isIntersecting; if (state.visible) loop(); }).observe(stage);

  const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  let last = performance.now(), raf = 0;
  function frame(now) {
    raf = 0;
    const dt = Math.min(0.05, (now - last) / 1000); last = now;
    const w = canvas.clientWidth, h = canvas.clientHeight, dpr = Math.min(2, devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
    if (state.ready) {
      if (!still && state.intro < 1) state.intro = Math.min(1, state.intro + dt / 2.6);
      if (!state.paused) { state.yaw += dt * (0.12 + 0.5 * Math.exp(-state.clock / 1.6)); state.clock += dt; }   // a quicker first turn shows the depth
      const p = state.p;
      const m3 = still ? (p < 0.3 ? 1 : 0) : 1 - smooth(0.12, 0.45, p);
      const mg = still ? (p < 0.62 ? 0 : 1) : smooth(0.55, 0.8, p);
      const aspect = w / h, wide = aspect > 1.25;
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(u.u_intro, state.intro); gl.uniform1f(u.u_m3, m3); gl.uniform1f(u.u_mg, mg);
      gl.uniform1f(u.u_yaw, (state.yaw + state.drag) * m3); gl.uniform1f(u.u_pitch, 0.62 * m3);   // tilted as a volume in 3D, swept face-on as it flattens
      gl.uniform1f(u.u_aspect, aspect);
      const zoom = (wide ? 0.8 : 0.9 * Math.min(1, aspect)) * (1 - 0.14 * mg);
      gl.uniform1f(u.u_zoom, zoom);
      gl.uniform1f(u.u_size, (wide ? 2.7 : 2.3) * dpr);
      gl.uniform1f(u.u_time, state.clock);
      const ox = wide ? 0.3 + 0.12 * mg : 0, oy = wide ? 0 : 0.2 - 0.06 * mg;
      gl.uniform1f(u.u_ox, ox); gl.uniform1f(u.u_oy, oy);
      gl.drawArrays(gl.POINTS, 0, N);
      if (labelBox) placeLabels(mg, zoom, aspect, ox, oy, w, h);
    }
    if (state.visible && (!state.paused || state.intro < 1 || dragging)) raf = requestAnimationFrame(frame);
  }
  function placeLabels(mg, zoom, aspect, ox, oy, w, h) {
    labelBox.style.opacity = String(smooth(0.6, 0.9, mg));
    const on = stage.querySelector('.stage-captions li.on'), sr = stage.getBoundingClientRect(), cr = on && on.getBoundingClientRect();
    const cap = cr && { left: cr.left - sr.left, right: cr.right - sr.left, top: cr.top - Math.max(0, sr.top), bottom: cr.bottom - Math.max(0, sr.top) };
    const placed = [];   // larger groups first, so they keep their place
    [...labelBox.children].map((el, i) => [el, i]).sort((m, n) => (groups[n[1]] ? groups[n[1]].share : 0) - (groups[m[1]] ? groups[m[1]].share : 0)).forEach(([el, i]) => {
      const c = centers[i]; if (!c) return;
      const sx = ((c[0] * zoom) / aspect + ox + 1) / 2 * w, sy = (1 - (((c[1] - c[2] - 0.02) * zoom) + oy + 1) / 2) * h;
      const lw = el.offsetWidth, lh = el.offsetHeight, l = Math.min(w - lw - 8, Math.max(8, sx - lw / 2));
      const above = (1 - (((c[1] + c[2] + 0.02) * zoom) + oy + 1) / 2) * h - lh;
      const hit = (y) => (cap && l < cap.right + 8 && l + lw > cap.left - 8 && y < cap.bottom + 8 && y + lh > cap.top - 8) || placed.some((r) => l < r[0] + r[2] + 4 && l + lw > r[0] - 4 && y < r[1] + r[3] + 2 && y + lh > r[1] - 2);
      const y = !hit(sy) ? sy : !hit(above) ? above : null;   // below the cluster, else above it, else hidden
      el.style.visibility = y === null ? 'hidden' : 'visible';
      if (y !== null) { el.style.transform = `translate(${l.toFixed(1)}px, ${y.toFixed(1)}px)`; placed.push([l, y, lw, lh]); }
    });
  }
  function loop() { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } }
  function kick() { if (state.visible) loop(); }
  addEventListener('resize', kick);
  canvas.addEventListener('pointermove', () => { if (dragging) kick(); });
  loop();
})();
