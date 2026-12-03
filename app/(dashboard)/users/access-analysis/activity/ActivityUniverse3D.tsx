"use client";

/**
 * ActivityUniverse3D — the 3D arm of the activity universe.
 *
 * Renders the CURRENT sampled set as a GPU point cloud (THREE.Points +
 * ShaderMaterial) plus same-author links (THREE.LineSegments), with damped
 * OrbitControls and an idle auto-orbit that pauses for hover/interaction.
 *
 * Positions are the true 3D PaCMAP embedding when the payload carries it
 * (positions3), with the month-depth cube as the disclosed fallback. The
 * group-by/strength morph runs ENTIRELY on the GPU: base positions and clump
 * targets are two vertex attributes and the slider only moves a uMix uniform
 * (eased per frame) — zero per-frame CPU buffer writes, so the morph stays
 * smooth at any point count. Links carry the same attribute pair and ride the
 * morph in lockstep.
 */

import { useEffect, useMemo, useRef } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CLUMP_PULL, buildClumpLayout3 } from "./activityClump3";
import {
  ACTIVITY_AMBIENT_AMPLITUDE,
  AUTO_ORBIT_RESUME_MS,
  advanceActivityMix,
  shouldAutoOrbit,
} from "./activityMotion";

const POINT_VERT = `
in float aSelected;
out vec4 vColor;
out float vSelected;
uniform float uSizeScale;
uniform float uMix;
uniform float uHasSelection;
uniform float uTime;
uniform float uAmbient;
uniform float uNodeTextureWidth;
uniform sampler2D uPositionTex;
uniform sampler2D uTargetTex;
uniform sampler2D uColorTex;
ivec2 nodeTexel(int nodeIndex) {
  int width = int(uNodeTextureWidth);
  return ivec2(nodeIndex % width, nodeIndex / width);
}
void main() {
  int nodeIndex = gl_VertexID;
  ivec2 texel = nodeTexel(nodeIndex);
  vec3 base = texelFetch(uPositionTex, texel, 0).xyz;
  vec3 target = texelFetch(uTargetTex, texel, 0).xyz;
  vColor = texelFetch(uColorTex, texel, 0);
  vSelected = aSelected;
  vec3 p = mix(base, target, uMix);
  float phase = fract(sin(dot(base, vec3(12.9898, 78.233, 37.719))) * 43758.5453) * 6.2831853;
  p += vec3(
    cos(phase + uTime),
    sin(phase * 0.83 + uTime),
    cos(phase * 1.27 + uTime * 0.7) * 0.55
  ) * uAmbient * ${ACTIVITY_AMBIENT_AMPLITUDE.toFixed(1)};
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  // The source radius is a 2D world-unit value (1.5–3.5), so compress it to a
  // subtle screen-space weight instead of making recent events 2.3x wider.
  float weight = mix(0.9, 1.1, clamp((position.x - 1.5) / 2.0, 0.0, 1.0));
  float sizeMul = mix(1.0, aSelected > 0.5 ? 1.35 : 0.8, uHasSelection);
  gl_PointSize = clamp(weight * sizeMul * uSizeScale / -mv.z, 0.85, 10.0);
  gl_Position = projectionMatrix * mv;
}`;

const POINT_FRAG = `
in vec4 vColor;
in float vSelected;
uniform float uHasSelection;
out vec4 outColor;
void main() {
  vec2 d = gl_PointCoord - vec2(0.5);
  float r = dot(d, d);
  if (r > 0.25) discard;
  float a = smoothstep(0.25, 0.16, r) * vColor.a;
  // Dim everything that is not in the selection once a selection exists.
  float dim = mix(1.0, vSelected > 0.5 ? 1.0 : 0.12, uHasSelection);
  outColor = vec4(vColor.rgb, a * dim);
}`;

const LINK_VERT = `
out vec4 vColor;
uniform float uMix;
uniform float uTime;
uniform float uAmbient;
uniform float uNodeTextureWidth;
uniform sampler2D uPositionTex;
uniform sampler2D uTargetTex;
uniform sampler2D uColorTex;
ivec2 nodeTexel(int nodeIndex) {
  int width = int(uNodeTextureWidth);
  return ivec2(nodeIndex % width, nodeIndex / width);
}
void main() {
  int nodeIndex = int(position.x + 0.5);
  ivec2 texel = nodeTexel(nodeIndex);
  vec3 base = texelFetch(uPositionTex, texel, 0).xyz;
  vec3 target = texelFetch(uTargetTex, texel, 0).xyz;
  vColor = texelFetch(uColorTex, texel, 0);
  vec3 p = mix(base, target, uMix);
  float phase = fract(sin(dot(base, vec3(12.9898, 78.233, 37.719))) * 43758.5453) * 6.2831853;
  p += vec3(
    cos(phase + uTime),
    sin(phase * 0.83 + uTime),
    cos(phase * 1.27 + uTime * 0.7) * 0.55
  ) * uAmbient * ${ACTIVITY_AMBIENT_AMPLITUDE.toFixed(1)};
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}`;

const LINK_FRAG = `
in vec4 vColor;
uniform float uOpacity;
uniform vec3 uBackground;
out vec4 outColor;
void main() {
  outColor = vec4(mix(uBackground, vColor.rgb, vColor.a * uOpacity), 1.0);
}`;

export interface ActivityUniverse3DProps {
  /** Stride-3 xyz of the sampled set (true 3D embedding or month-depth fallback). */
  positions3: Float32Array;
  /** Stride-4 RGBA 0–1, aligned. */
  colors4: Float32Array;
  /** Per-point size, aligned. */
  sizes: Float32Array;
  /** Same-author links as rendered-index pairs (2 entries per link; cosmos ships f32). */
  links: Float32Array | Uint32Array | number[];
  /** Per-point group-by category ids (null = no grouping). */
  groupCatIds: Uint16Array | null;
  /** Dimensions-panel strength 0–100 → morph mix. */
  strength: number;
  backgroundColor: string;
  reducedMotion: boolean;
  /** Imperative handle for the 3D lasso (project → screen hit-test + controls freeze). */
  onHandleReady?: (handle: ActivityUniverse3DHandle) => void;
}

export interface ActivityUniverse3DHandle {
  /**
   * Project every rendered point through the live camera (using the CURRENT
   * morph mix) into the overlay's screen space and return the rendered indices
   * whose projection falls inside the lasso polygon. Behind-camera points are
   * excluded.
   */
  findPointsInPolygon: (path: [number, number][], width: number, height: number) => number[];
  /**
   * Nearest rendered point within radiusPx of the given screen coord, through
   * the live camera at the CURRENT morph mix (the 3D magnetic-hover seam).
   * Returns the rendered index plus its projected screen position, or null.
   */
  findNearestPoint: (
    x: number,
    y: number,
    width: number,
    height: number,
    radiusPx: number,
  ) => { index: number; screenXY: [number, number] } | null;
  /** Freeze/thaw OrbitControls so a lasso drag selects instead of rotating. */
  setControlsEnabled: (enabled: boolean) => void;
  /** Highlight the selected rendered indices (dims the rest); [] clears. */
  setSelectedIndices: (indices: number[]) => void;
  /**
   * Fly the orbit target to one rendered point (at its CURRENT morph position)
   * and dolly in along the existing view direction.
   */
  focusPoint: (index: number, durationMs: number) => void;
  /** Fly the orbit target to a group-by cluster centroid. */
  focusCluster: (index: number, durationMs: number) => void;
  projectClusterLabel: (
    index: number,
  ) => { screenXY: [number, number]; screenRadius: number; opacity: number } | null;
}

export function buildGpuIndexedLinkGeometry(links: Float32Array): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute("position", new THREE.BufferAttribute(links, 1));
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1);
  return geometry;
}

function activityTextureDimensions(
  count: number,
  maxTextureSize: number,
): readonly [number, number] {
  if (count <= 0) return [1, 1];
  if (maxTextureSize < 1 || count > maxTextureSize * maxTextureSize) {
    throw new Error(`ActivityUniverse3D: ${count} nodes exceed the GPU texture limit`);
  }
  const minWidth = Math.ceil(count / maxTextureSize);
  const idealWidth = Math.min(maxTextureSize, Math.ceil(Math.sqrt(count)));
  for (let width = idealWidth; width >= minWidth; width--) {
    if (count % width === 0) return [width, count / width];
  }
  return [idealWidth, Math.ceil(count / idealWidth)];
}

export function createGpuNodeTexture(
  source: Float32Array,
  itemSize: 3 | 4,
  count: number,
  maxTextureSize: number,
): THREE.DataTexture {
  if (source.length !== count * itemSize) {
    throw new Error("ActivityUniverse3D: node texture data is not aligned");
  }
  const [width, height] = activityTextureDimensions(count, maxTextureSize);
  const required = width * height * 4;
  const data =
    itemSize === 4 && required === source.length ? source : new Float32Array(required);
  if (data !== source) {
    if (itemSize === 4) data.set(source);
    else {
      for (let node = 0; node < count; node++) {
        data[node * 4] = source[node * 3];
        data[node * 4 + 1] = source[node * 3 + 1];
        data[node * 4 + 2] = source[node * 3 + 2];
      }
    }
  }
  const texture = new THREE.DataTexture(
    data,
    width,
    height,
    THREE.RGBAFormat,
    THREE.FloatType,
  );
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.generateMipmaps = false;
  texture.needsUpdate = true;
  return texture;
}

/** Even-odd ray-cast point-in-polygon on screen coords. */
function pointInPolygon(x: number, y: number, poly: [number, number][]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i];
    const [xj, yj] = poly[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export interface ProjectedMagnetResult {
  index: number;
  distanceSq: number;
  screenXY: [number, number];
}

export function clusterFacingOpacity(
  cluster: { x: number; y: number; z: number },
  cloud: { x: number; y: number; z: number },
  camera: { x: number; y: number; z: number },
): number {
  const rx = cluster.x - cloud.x;
  const ry = cluster.y - cloud.y;
  const rz = cluster.z - cloud.z;
  const vx = camera.x - cloud.x;
  const vy = camera.y - cloud.y;
  const vz = camera.z - cloud.z;
  const denominator = Math.hypot(rx, ry, rz) * Math.hypot(vx, vy, vz);
  if (denominator < 1e-9) return 1;
  const facing = (rx * vx + ry * vy + rz * vz) / denominator;
  const t = Math.max(0, Math.min(1, (facing + 0.12) / 0.32));
  return t * t * (3 - 2 * t);
}

export function scanProjectedMagnetPhase(
  positions3: Float32Array,
  targets3: Float32Array,
  mix: number,
  viewProjection: readonly number[],
  x: number,
  y: number,
  width: number,
  height: number,
  radiusPx: number,
  step: number,
  phase: number,
  current: ProjectedMagnetResult = {
    index: -1,
    distanceSq: Number.POSITIVE_INFINITY,
    screenXY: [0, 0],
  },
): ProjectedMagnetResult {
  const e = viewProjection;
  let best = current.index;
  let bestSq = current.distanceSq;
  let bestXY = current.screenXY;
  const n = positions3.length / 3;
  for (let i = phase; i < n; i += step) {
    const b = i * 3;
    const px = positions3[b] + (targets3[b] - positions3[b]) * mix;
    const py = positions3[b + 1] + (targets3[b + 1] - positions3[b + 1]) * mix;
    const pz = positions3[b + 2] + (targets3[b + 2] - positions3[b + 2]) * mix;
    const w = e[3] * px + e[7] * py + e[11] * pz + e[15];
    if (w <= 0) continue;
    const cz = (e[2] * px + e[6] * py + e[10] * pz + e[14]) / w;
    if (cz > 1 || cz < -1) continue;
    const cx = (e[0] * px + e[4] * py + e[8] * pz + e[12]) / w;
    const cy = (e[1] * px + e[5] * py + e[9] * pz + e[13]) / w;
    const sx = (cx * 0.5 + 0.5) * width;
    const sy = (-cy * 0.5 + 0.5) * height;
    const distanceSq = (sx - x) ** 2 + (sy - y) ** 2;
    if (distanceSq < bestSq) {
      best = i;
      bestSq = distanceSq;
      bestXY = [sx, sy];
    }
  }
  return { index: best, distanceSq: bestSq, screenXY: bestXY };
}

interface ThreeCtx {
  renderer: THREE.WebGLRenderer;
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  controls: OrbitControls;
  points?: THREE.Points;
  pointGeom?: THREE.BufferGeometry;
  pointMat?: THREE.ShaderMaterial;
  lines?: THREE.LineSegments;
  lineGeom?: THREE.BufferGeometry;
  lineMat?: THREE.ShaderMaterial;
  positionTex?: THREE.DataTexture;
  targetTex?: THREE.DataTexture;
  colorTex?: THREE.DataTexture;
  positions3?: Float32Array;
  targets3?: Float32Array;
  colors4?: Float32Array;
  clumpCenters3?: Float32Array;
  clumpRadii?: Float32Array;
  cloudCenter: THREE.Vector3;
  raf: number;
  dirty: boolean;
  uMix: number;
  uMixGoal: number;
  lastFrameMs: number;
  resumeAt: number;
  fitted: boolean;
  cameraRevision: number;
  cameraMovingUntil: number;
  geometryRevision: number;
  /** Cloud half-extent — sets point scale and the focus dolly distance. */
  scale: number;
  /** Active focus flight (null when idle). */
  flight: {
    t0: number;
    dur: number;
    fromTarget: THREE.Vector3;
    toTarget: THREE.Vector3;
    fromCam: THREE.Vector3;
    toCam: THREE.Vector3;
  } | null;
  ro?: ResizeObserver;
}

/** Cubic ease-out — matches the 2D focus tween's feel. */
const easeOut = (t: number): number => 1 - (1 - t) ** 3;

export function ActivityUniverse3D({
  positions3,
  colors4,
  sizes,
  links,
  groupCatIds,
  strength,
  backgroundColor,
  reducedMotion,
  onHandleReady,
}: ActivityUniverse3DProps): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement>(null);
  const three = useRef<ThreeCtx | null>(null);
  const onHandleReadyRef = useRef(onHandleReady);
  onHandleReadyRef.current = onHandleReady;
  const clumpLayout = useMemo(
    () => buildClumpLayout3(positions3, groupCatIds),
    [positions3, groupCatIds],
  );
  const targets = clumpLayout.targets;
  // Live selection attribute (per rendered point), reused across rebuilds.
  const selectedAttrRef = useRef<Float32Array>(new Float32Array(0));

  // One-time scene setup. The loop renders only while something is animating:
  // camera damping, an unsettled uMix ease, or an explicit dirty.
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const renderer = new THREE.WebGLRenderer({
      antialias: false,
      alpha: true,
      powerPreference: "high-performance",
    });
    renderer.setPixelRatio(1);
    renderer.setSize(el.clientWidth, el.clientHeight);
    el.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(
      60,
      el.clientWidth / Math.max(1, el.clientHeight),
      0.1,
      1_000_000,
    );

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.rotateSpeed = 0.9;
    controls.zoomSpeed = 0.9;
    controls.autoRotateSpeed = 0.35;
    const setAutoOrbit = (enabled: boolean): void => {
      controls.autoRotate = enabled;
      el.dataset.autoOrbit = enabled ? "true" : "false";
    };
    setAutoOrbit(!reducedMotion);

    const ctx: ThreeCtx = {
      renderer,
      scene,
      camera,
      controls,
      raf: 0,
      dirty: true,
      uMix: 0,
      uMixGoal: 0,
      lastFrameMs: 0,
      resumeAt: Number.POSITIVE_INFINITY,
      fitted: false,
      cameraRevision: 0,
      cameraMovingUntil: 0,
      geometryRevision: 0,
      cloudCenter: new THREE.Vector3(),
      scale: 1,
      flight: null,
    };
    three.current = ctx;

    const onControlsChange = (): void => {
      ctx.cameraRevision += 1;
      ctx.cameraMovingUntil = performance.now() + 50;
      ctx.dirty = true;
    };
    controls.addEventListener("change", onControlsChange);
    const onControlsStart = (): void => {
      setAutoOrbit(false);
      ctx.resumeAt = Number.POSITIVE_INFINITY;
    };
    const onControlsEnd = (): void => {
      ctx.resumeAt = performance.now() + AUTO_ORBIT_RESUME_MS;
    };
    controls.addEventListener("start", onControlsStart);
    controls.addEventListener("end", onControlsEnd);

    const loop = (): void => {
      ctx.raf = requestAnimationFrame(loop);
      const nowMs = performance.now();
      const elapsedMs = ctx.lastFrameMs > 0 ? nowMs - ctx.lastFrameMs : 16.67;
      ctx.lastFrameMs = nowMs;
      if (
        !controls.autoRotate &&
        Number.isFinite(ctx.resumeAt) &&
        shouldAutoOrbit(reducedMotion, nowMs, ctx.resumeAt)
      ) {
        setAutoOrbit(true);
        ctx.resumeAt = Number.POSITIVE_INFINITY;
      }
      // Focus flight owns the camera while it runs — applied BEFORE
      // controls.update() so damping settles onto the flown-to pose.
      let flying = false;
      if (ctx.flight) {
        const f = ctx.flight;
        const k = f.dur <= 0 ? 1 : Math.min(1, (nowMs - f.t0) / f.dur);
        const e = easeOut(k);
        controls.target.lerpVectors(f.fromTarget, f.toTarget, e);
        camera.position.lerpVectors(f.fromCam, f.toCam, e);
        flying = true;
        if (k >= 1) {
          ctx.flight = null;
        }
      }
      const moved = controls.update();
      const delta = ctx.uMixGoal - ctx.uMix;
      let mixing = false;
      if (Math.abs(delta) > 0.0005) {
        ctx.uMix = advanceActivityMix(
          ctx.uMix,
          ctx.uMixGoal,
          elapsedMs,
          reducedMotion,
        );
        if (ctx.pointMat) ctx.pointMat.uniforms.uMix.value = ctx.uMix;
        if (ctx.lineMat) ctx.lineMat.uniforms.uMix.value = ctx.uMix;
        mixing = true;
      }
      const living = (ctx.pointMat?.uniforms.uAmbient.value ?? 0) > 0;
      if (living) {
        const seconds = nowMs / 1000;
        if (ctx.pointMat) ctx.pointMat.uniforms.uTime.value = seconds;
        if (ctx.lineMat) ctx.lineMat.uniforms.uTime.value = seconds;
      }
      if (!living && !moved && !mixing && !flying && !ctx.dirty) return;
      ctx.dirty = false;
      renderer.render(scene, camera);
    };
    ctx.raf = requestAnimationFrame(loop);

    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(1, h);
      camera.updateProjectionMatrix();
      ctx.dirty = true;
    });
    ro.observe(el);
    ctx.ro = ro;

    return () => {
      cancelAnimationFrame(ctx.raf);
      ro.disconnect();
      controls.removeEventListener("change", onControlsChange);
      controls.removeEventListener("start", onControlsStart);
      controls.removeEventListener("end", onControlsEnd);
      controls.dispose();
      ctx.pointGeom?.dispose();
      ctx.pointMat?.dispose();
      ctx.lineGeom?.dispose();
      ctx.lineMat?.dispose();
      ctx.positionTex?.dispose();
      ctx.targetTex?.dispose();
      ctx.colorTex?.dispose();
      renderer.dispose();
      el.removeChild(renderer.domElement);
      three.current = null;
    };
  }, [reducedMotion]);

  useEffect(() => {
    const ctx = three.current;
    if (!ctx) return;
    const color = new THREE.Color(backgroundColor);
    ctx.renderer.setClearColor(color, 1);
    if (ctx.lineMat) ctx.lineMat.uniforms.uBackground.value.copy(color);
    ctx.dirty = true;
  }, [backgroundColor]);

  // (Re)build point + link geometry whenever the sampled set changes.
  useEffect(() => {
    const ctx = three.current;
    if (!ctx) return;
    const n = positions3.length / 3;
    const ambient = reducedMotion || n > 1_000_000 ? 0 : 1;

    if (ctx.points) {
      ctx.scene.remove(ctx.points);
      ctx.pointGeom?.dispose();
      ctx.pointMat?.dispose();
      ctx.points = undefined;
    }
    if (ctx.lines) {
      ctx.scene.remove(ctx.lines);
      ctx.lineGeom?.dispose();
      ctx.lineMat?.dispose();
      ctx.lines = undefined;
    }
    ctx.positionTex?.dispose();
    ctx.targetTex?.dispose();
    ctx.colorTex?.dispose();
    ctx.positionTex = undefined;
    ctx.targetTex = undefined;
    ctx.colorTex = undefined;
    ctx.positions3 = undefined;
    ctx.targets3 = undefined;
    ctx.colors4 = undefined;
    if (n === 0) {
      ctx.dirty = true;
      return;
    }

    let maxAbs = 1;
    let sumX = 0;
    let sumY = 0;
    let sumZ = 0;
    for (let i = 0; i < positions3.length; i += 3) {
      const x = positions3[i];
      const y = positions3[i + 1];
      const z = positions3[i + 2];
      maxAbs = Math.max(maxAbs, Math.abs(x), Math.abs(y), Math.abs(z));
      sumX += x;
      sumY += y;
      sumZ += z;
    }
    ctx.cloudCenter.set(sumX / n, sumY / n, sumZ / n);

    // Full-corpus fill rate dominates frame pacing; supersampling a 4.9M-node
    // cloud adds fragments but no readable detail.
    const ratio = n > 1_000_000 ? 1 : Math.min(window.devicePixelRatio || 1, 2);
    if (ctx.renderer.getPixelRatio() !== ratio) {
      const el = ctx.renderer.domElement.parentElement;
      ctx.renderer.setPixelRatio(ratio);
      if (el) ctx.renderer.setSize(el.clientWidth, el.clientHeight);
    }

    // Selection attribute persists across rebuilds only when the count matches;
    // a genuine set swap resets it (stale rendered indices would mislead).
    if (selectedAttrRef.current.length !== n) selectedAttrRef.current = new Float32Array(n);
    const maxTextureSize = ctx.renderer.capabilities.maxTextureSize;
    const positionTex = createGpuNodeTexture(positions3, 3, n, maxTextureSize);
    const targetTex = createGpuNodeTexture(targets, 3, n, maxTextureSize);
    const colorTex = createGpuNodeTexture(colors4, 4, n, maxTextureSize);
    const nodeTextureWidth = positionTex.image.width;
    ctx.positionTex = positionTex;
    ctx.targetTex = targetTex;
    ctx.colorTex = colorTex;
    ctx.positions3 = positions3;
    ctx.targets3 = targets;
    ctx.colors4 = colors4;
    ctx.clumpCenters3 = clumpLayout.centers3;
    ctx.clumpRadii = clumpLayout.radii;

    // Point geometry only owns size + selection. Positions, morph targets, and
    // colors live once in node textures shared with every link endpoint.
    const pointGeom = new THREE.BufferGeometry();
    pointGeom.setAttribute("position", new THREE.BufferAttribute(sizes, 1));
    pointGeom.setAttribute("aSelected", new THREE.BufferAttribute(selectedAttrRef.current, 1));
    pointGeom.boundingSphere = new THREE.Sphere(new THREE.Vector3(), maxAbs * 2);
    const hasSelection = selectedAttrRef.current.some((v) => v > 0.5) ? 1 : 0;
    const pointMat = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      vertexShader: POINT_VERT,
      fragmentShader: POINT_FRAG,
      uniforms: {
        uSizeScale: { value: maxAbs * 2.4 },
        uMix: { value: three.current?.uMix ?? 0 },
        uHasSelection: { value: hasSelection },
        uTime: { value: performance.now() / 1000 },
        uAmbient: { value: ambient },
        uNodeTextureWidth: { value: nodeTextureWidth },
        uPositionTex: { value: positionTex },
        uTargetTex: { value: targetTex },
        uColorTex: { value: colorTex },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
    });
    const points = new THREE.Points(pointGeom, pointMat);
    points.frustumCulled = false;
    ctx.scene.add(points);
    ctx.points = points;
    ctx.pointGeom = pointGeom;
    ctx.pointMat = pointMat;
    ctx.geometryRevision += 1;

    // Same-author links: one scalar node index per endpoint. The vertex shader
    // resolves position, target, and color from the shared node textures.
    const linkCount = links.length / 2;
    if (linkCount > 0) {
      const endpointIndices =
        links instanceof Float32Array ? links : Float32Array.from(links);
      const lineGeom = buildGpuIndexedLinkGeometry(endpointIndices);
      const lineMat = new THREE.ShaderMaterial({
        glslVersion: THREE.GLSL3,
        vertexShader: LINK_VERT,
        fragmentShader: LINK_FRAG,
        uniforms: {
          uMix: { value: three.current?.uMix ?? 0 },
          uOpacity: { value: linkCount > 100_000 ? 0.12 : 0.16 },
          uBackground: { value: new THREE.Color(backgroundColor) },
          uTime: { value: performance.now() / 1000 },
          uAmbient: { value: ambient },
          uNodeTextureWidth: { value: nodeTextureWidth },
          uPositionTex: { value: positionTex },
          uTargetTex: { value: targetTex },
          uColorTex: { value: colorTex },
        },
        transparent: false,
        depthWrite: true,
      });
      const lines = new THREE.LineSegments(lineGeom, lineMat);
      lines.frustumCulled = false;
      ctx.scene.add(lines);
      ctx.lines = lines;
      ctx.lineGeom = lineGeom;
      ctx.lineMat = lineMat;
    }

    // Fit the camera once — later set swaps keep the user's viewpoint (same
    // embedding space); only the size scale re-tunes.
    ctx.scale = maxAbs;
    if (!ctx.fitted) {
      ctx.camera.position.set(0, 0, maxAbs * 2.4);
      ctx.camera.near = maxAbs / 1000;
      ctx.camera.far = maxAbs * 40;
      ctx.camera.updateProjectionMatrix();
      ctx.controls.target.set(0, 0, 0);
      ctx.controls.update();
      ctx.fitted = true;
    }
    ctx.dirty = true;
    // Colors/targets rebuild here too, but their PROP changes alone update the
    // live attributes in place below — no geometry churn, no camera jump.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [positions3, sizes, links]);

  // Color-by swap: replace one shared node texture; links need no endpoint walk.
  useEffect(() => {
    const ctx = three.current;
    if (!ctx || !ctx.colorTex || ctx.colors4 === colors4) return;
    const next = createGpuNodeTexture(
      colors4,
      4,
      colors4.length / 4,
      ctx.renderer.capabilities.maxTextureSize,
    );
    ctx.colorTex.dispose();
    ctx.colorTex = next;
    ctx.colors4 = colors4;
    if (ctx.pointMat) ctx.pointMat.uniforms.uColorTex.value = next;
    if (ctx.lineMat) ctx.lineMat.uniforms.uColorTex.value = next;
    ctx.dirty = true;
  }, [colors4]);

  // Group-by swap: replace one shared target texture; links follow automatically.
  useEffect(() => {
    const ctx = three.current;
    if (!ctx || !ctx.targetTex) return;
    ctx.clumpCenters3 = clumpLayout.centers3;
    ctx.clumpRadii = clumpLayout.radii;
    if (ctx.targets3 === targets) return;
    const next = createGpuNodeTexture(
      targets,
      3,
      targets.length / 3,
      ctx.renderer.capabilities.maxTextureSize,
    );
    ctx.targetTex.dispose();
    ctx.targetTex = next;
    ctx.targets3 = targets;
    if (ctx.pointMat) ctx.pointMat.uniforms.uTargetTex.value = next;
    if (ctx.lineMat) ctx.lineMat.uniforms.uTargetTex.value = next;
    ctx.geometryRevision += 1;
    ctx.dirty = true;
  }, [clumpLayout, targets]);

  // Strength slider → eased uMix goal (the loop tweens the uniform).
  useEffect(() => {
    const ctx = three.current;
    if (!ctx) return;
    ctx.uMixGoal = Math.max(0, Math.min(1, strength / 100));
    ctx.dirty = true;
  }, [strength]);

  // Publish the imperative handle once (reads live geometry/camera at call time,
  // so it stays correct across rebuilds, morphs, and orbits).
  useEffect(() => {
    if (!onHandleReadyRef.current) return;
    const proj = new THREE.Vector3();
    const clusterCenter = new THREE.Vector3();
    const clusterEdge = new THREE.Vector3();
    const cameraRight = new THREE.Vector3();
    const vpMatrix = new THREE.Matrix4();
    let scanRevision = -1;
    let scanGeometryRevision = -1;
    let scanMix = Number.NaN;
    let scanPoint: [number, number] = [Number.NaN, Number.NaN];
    let scanSize: [number, number, number] = [0, 0, 0];
    let scanStep = 1;
    let scanPhase = 0;
    let scanResult: ProjectedMagnetResult = {
      index: -1,
      distanceSq: Number.POSITIVE_INFINITY,
      screenXY: [0, 0],
    };
    const focus = (ctx: ThreeCtx, to: THREE.Vector3, durationMs: number): void => {
      ctx.controls.autoRotate = false;
      ctx.renderer.domElement.parentElement?.setAttribute("data-auto-orbit", "false");
      ctx.resumeAt = performance.now() + durationMs + AUTO_ORBIT_RESUME_MS;
      const dir = new THREE.Vector3()
        .subVectors(ctx.camera.position, ctx.controls.target)
        .normalize();
      if (dir.lengthSq() === 0) dir.set(0, 0, 1);
      ctx.flight = {
        t0: performance.now(),
        dur: durationMs,
        fromTarget: ctx.controls.target.clone(),
        toTarget: to,
        fromCam: ctx.camera.position.clone(),
        toCam: to.clone().addScaledVector(dir, Math.max(ctx.scale * 0.12, 1e-3)),
      };
      ctx.dirty = true;
    };
    const handle: ActivityUniverse3DHandle = {
      findPointsInPolygon: (path, width, height) => {
        const ctx = three.current;
        const pos = ctx?.positions3;
        const tgt = ctx?.targets3;
        if (!ctx || !pos || !tgt || path.length < 3) return [];
        const mix = ctx.uMix;
        ctx.camera.updateMatrixWorld();
        const out: number[] = [];
        const n = pos.length / 3;
        for (let i = 0; i < n; i++) {
          const b = i * 3;
          proj.set(
            pos[b] + (tgt[b] - pos[b]) * mix,
            pos[b + 1] + (tgt[b + 1] - pos[b + 1]) * mix,
            pos[b + 2] + (tgt[b + 2] - pos[b + 2]) * mix,
          );
          proj.project(ctx.camera);
          if (proj.z > 1 || proj.z < -1) continue; // outside the near/far frustum
          const sx = (proj.x * 0.5 + 0.5) * width;
          const sy = (-proj.y * 0.5 + 0.5) * height;
          if (pointInPolygon(sx, sy, path)) out.push(i);
        }
        return out;
      },
      findNearestPoint: (x, y, width, height, radiusPx) => {
        const ctx = three.current;
        const pos = ctx?.positions3;
        const tgt = ctx?.targets3;
        if (!ctx || !pos || !tgt) return null;
        // Hover owns a stable camera so the phased full-corpus scan can
        // converge. Orbit resumes through the normal idle timer after leave.
        if (!reducedMotion) {
          ctx.controls.autoRotate = false;
          ctx.renderer.domElement.parentElement?.setAttribute("data-auto-orbit", "false");
          ctx.resumeAt = performance.now() + AUTO_ORBIT_RESUME_MS;
        }
        // Wheel/orbit input owns the frame budget. Once the camera settles,
        // cover every residue in bounded phases and publish only the exact hit.
        if (performance.now() < ctx.cameraMovingUntil) {
          scanRevision = -1;
          return null;
        }
        const mix = ctx.uMix;
        const n = pos.length / 3;
        const changed =
          scanRevision !== ctx.cameraRevision ||
          scanGeometryRevision !== ctx.geometryRevision ||
          Math.abs(scanMix - mix) > 1e-6 ||
          scanPoint[0] !== x ||
          scanPoint[1] !== y ||
          scanSize[0] !== width ||
          scanSize[1] !== height ||
          scanSize[2] !== radiusPx;
        if (changed) {
          ctx.camera.updateMatrixWorld();
          vpMatrix
            .copy(ctx.camera.projectionMatrix)
            .multiply(ctx.camera.matrixWorldInverse);
          scanRevision = ctx.cameraRevision;
          scanGeometryRevision = ctx.geometryRevision;
          scanMix = mix;
          scanPoint = [x, y];
          scanSize = [width, height, radiusPx];
          scanStep = Math.max(1, Math.ceil(n / 200_000));
          scanPhase = 0;
          scanResult = {
            index: -1,
            distanceSq: Number.POSITIVE_INFINITY,
            screenXY: [0, 0],
          };
        }
        for (let batch = 0; batch < 4 && scanPhase < scanStep; batch++, scanPhase++) {
          scanResult = scanProjectedMagnetPhase(
            pos,
            tgt,
            mix,
            vpMatrix.elements,
            x,
            y,
            width,
            height,
            radiusPx,
            scanStep,
            scanPhase,
            scanResult,
          );
        }
        if (
          scanPhase < scanStep ||
          scanResult.index < 0 ||
          scanResult.distanceSq > radiusPx * radiusPx
        ) {
          return null;
        }
        return { index: scanResult.index, screenXY: scanResult.screenXY };
      },
      setControlsEnabled: (enabled) => {
        const ctx = three.current;
        if (!ctx) return;
        ctx.controls.enabled = enabled;
        if (!enabled) {
          ctx.controls.autoRotate = false;
          ctx.renderer.domElement.parentElement?.setAttribute("data-auto-orbit", "false");
          ctx.resumeAt = Number.POSITIVE_INFINITY;
        } else {
          ctx.resumeAt = performance.now() + AUTO_ORBIT_RESUME_MS;
        }
        ctx.dirty = true;
      },
      setSelectedIndices: (indices) => {
        const ctx = three.current;
        const attr = ctx?.pointGeom?.getAttribute("aSelected") as THREE.BufferAttribute | undefined;
        if (!ctx || !attr) return;
        const arr = attr.array as Float32Array;
        arr.fill(0);
        for (const i of indices) if (i >= 0 && i < arr.length) arr[i] = 1;
        attr.needsUpdate = true;
        if (ctx.pointMat) ctx.pointMat.uniforms.uHasSelection.value = indices.length > 0 ? 1 : 0;
        ctx.dirty = true;
      },
      focusPoint: (index, durationMs) => {
        const ctx = three.current;
        const pos = ctx?.positions3;
        const tgt = ctx?.targets3;
        if (!ctx || !pos || !tgt) return;
        const b = index * 3;
        if (b < 0 || b + 2 >= pos.length) return;
        const mix = ctx.uMix;
        const to = new THREE.Vector3(
          pos[b] + (tgt[b] - pos[b]) * mix,
          pos[b + 1] + (tgt[b + 1] - pos[b + 1]) * mix,
          pos[b + 2] + (tgt[b + 2] - pos[b + 2]) * mix,
        );
        focus(ctx, to, durationMs);
      },
      focusCluster: (index, durationMs) => {
        const ctx = three.current;
        const centers = ctx?.clumpCenters3;
        if (!ctx || !centers || index < 0 || index * 3 + 2 >= centers.length) return;
        const b = index * 3;
        focus(
          ctx,
          new THREE.Vector3(centers[b], centers[b + 1], centers[b + 2]),
          durationMs,
        );
      },
      projectClusterLabel: (index) => {
        const ctx = three.current;
        const centers = ctx?.clumpCenters3;
        const radii = ctx?.clumpRadii;
        if (!ctx || !centers || !radii || index < 0 || index >= radii.length) return null;
        const b = index * 3;
        const canvas = ctx.renderer.domElement;
        const width = canvas.clientWidth;
        const height = canvas.clientHeight;
        ctx.camera.updateMatrixWorld();
        clusterCenter.set(centers[b], centers[b + 1], centers[b + 2]);
        const opacity = clusterFacingOpacity(
          clusterCenter,
          ctx.cloudCenter,
          ctx.camera.position,
        );
        if (opacity <= 0.01) return null;
        proj.copy(clusterCenter).project(ctx.camera);
        if (
          !Number.isFinite(proj.x) ||
          proj.z < -1 ||
          proj.z > 1 ||
          proj.x < -1.2 ||
          proj.x > 1.2 ||
          proj.y < -1.2 ||
          proj.y > 1.2
        ) return null;
        cameraRight.setFromMatrixColumn(ctx.camera.matrixWorld, 0).normalize();
        clusterEdge
          .copy(clusterCenter)
          .addScaledVector(cameraRight, radii[index] * (1 - ctx.uMix * CLUMP_PULL))
          .project(ctx.camera);
        return {
          screenXY: [(proj.x * 0.5 + 0.5) * width, (-proj.y * 0.5 + 0.5) * height],
          screenRadius: Math.abs(clusterEdge.x - proj.x) * width * 0.5,
          opacity,
        };
      },
    };
    onHandleReadyRef.current(handle);
  }, []);

  return (
    <div ref={containerRef} data-testid="activity-universe-3d" className="absolute inset-0" />
  );
}
