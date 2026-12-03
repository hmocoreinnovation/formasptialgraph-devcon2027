"use client";

import { useEffect, useRef, type RefObject } from "react";
import type { GraphEventHandlers } from "../interactionTypes";
import {
  ACTIVITY_AMBIENT_AMPLITUDE,
  activityAmbientOffset2,
  advanceActivityMix,
} from "./activityMotion";

export interface ActivityUniverse2DView {
  center: [number, number];
  zoom: number;
}

export interface ActivityUniverse2DHandle {
  setPointSet(positions: Float32Array, colors: Float32Array, sizes?: Float32Array): void;
  setColors(colors: Float32Array): void;
  setLinks(links: Float32Array): void;
  setEventHandlers(handlers: GraphEventHandlers): void;
  findPointsInPolygon(path: [number, number][]): number[];
  screenToSpace(point: [number, number]): [number, number];
  spaceToScreen(point: [number, number]): [number, number];
  setSelectedIndices(indices: number[]): void;
  setHoveredIndex(index: number | null): void;
  focusPoint(index: number, durationMs: number): void;
  captureView(): ActivityUniverse2DView;
  restoreView(view: ActivityUniverse2DView, durationMs: number): void;
  resize(): void;
  setMorphTarget(positions: Float32Array): void;
  setMorphMix(mix: number, durationMs: number): void;
  getMorphMix(): number;
  setAmbientEnabled(enabled: boolean): void;
  getCurrentPosition(index: number): [number, number] | null;
  getRenderState(): { renderLinks: boolean; linkCount: number };
}

interface Props {
  containerRef: RefObject<HTMLDivElement | null>;
  positions: Float32Array;
  colors: Float32Array;
  links: Float32Array;
  morphTargets: Float32Array | null;
  morphStrength: number;
  ambientEnabled: boolean;
  reducedMotion: boolean;
  backgroundColor: string;
  onHandleReady: (handle: ActivityUniverse2DHandle) => void;
}

interface ViewState {
  centerX: number;
  centerY: number;
  baseScale: number;
  zoom: number;
  width: number;
  height: number;
}

export function zoomActivityView(
  view: ViewState,
  screen: [number, number],
  deltaY: number,
): void {
  const beforeScale = view.baseScale * view.zoom;
  const anchorX = view.centerX + (screen[0] - view.width / 2) / beforeScale;
  const anchorY = view.centerY - (screen[1] - view.height / 2) / beforeScale;
  const factor = Math.exp(Math.max(-20, Math.min(20, -deltaY * 0.001)));
  const nextZoom = view.zoom * factor;
  if (!Number.isFinite(nextZoom) || nextZoom <= 0) return;
  view.zoom = nextZoom;
  const afterScale = view.baseScale * view.zoom;
  view.centerX = anchorX - (screen[0] - view.width / 2) / afterScale;
  view.centerY = anchorY + (screen[1] - view.height / 2) / afterScale;
}

export function panActivityView(view: ViewState, dx: number, dy: number): void {
  const scale = view.baseScale * view.zoom;
  view.centerX -= dx / scale;
  view.centerY += dy / scale;
}

export function activityPointSize(zoom: number): number {
  return Math.min(6, Math.max(3, Math.sqrt(Math.max(0, zoom)) * 3));
}

export function createFrameDrawScheduler(
  draw: (timestamp: number) => void,
  raf: (callback: FrameRequestCallback) => number = requestAnimationFrame,
  cancelRaf: (id: number) => void = cancelAnimationFrame,
  shouldContinue: () => boolean = () => false,
): (() => void) & { cancel: () => void } {
  let frame = 0;
  const schedule = (() => {
    if (frame) return;
    frame = raf((timestamp) => {
      frame = 0;
      draw(timestamp);
      if (shouldContinue()) schedule();
    });
  }) as (() => void) & { cancel: () => void };
  schedule.cancel = () => {
    if (!frame) return;
    cancelRaf(frame);
    frame = 0;
  };
  return schedule;
}

const VERTEX = `#version 300 es
precision highp float;
layout(location=0) in vec2 aPosition;
layout(location=1) in vec4 aColor;
layout(location=2) in vec2 aTarget;
uniform vec2 uCenter;
uniform vec2 uViewport;
uniform float uPixelsPerUnit;
uniform float uPointSize;
uniform float uMorphMix;
uniform vec2 uAmbientRotation;
uniform float uAmbient;
out vec4 vColor;
void main() {
  float n = float(gl_VertexID + 1);
  vec2 seed = vec2(
    fract(n * 0.754877666) * 2.0 - 1.0,
    fract(n * 0.569840296 + 0.438) * 2.0 - 1.0
  );
  seed *= inversesqrt(max(dot(seed, seed), 0.04));
  vec2 drift = vec2(
    seed.x * uAmbientRotation.x - seed.y * uAmbientRotation.y,
    seed.x * uAmbientRotation.y + seed.y * uAmbientRotation.x
  ) * vec2(
    ${ACTIVITY_AMBIENT_AMPLITUDE.toFixed(1)},
    ${(ACTIVITY_AMBIENT_AMPLITUDE * 0.72).toFixed(3)}
  ) * uAmbient;
  vec2 point = mix(aPosition, aTarget, uMorphMix);
  vec2 screen = (point - uCenter) * uPixelsPerUnit;
  screen += drift;
  vec2 clip = screen * 2.0 / uViewport;
  gl_Position = vec4(clip, 0.0, 1.0);
  gl_PointSize = uPointSize;
  vColor = aColor;
}`;

const FRAGMENT = `#version 300 es
precision mediump float;
in vec4 vColor;
uniform float uOpacity;
uniform float uPointPass;
out vec4 outColor;
void main() {
  vec3 color = vColor.rgb;
  float alpha = uOpacity;
  if (uPointPass > 0.5) {
    vec2 point = gl_PointCoord * 2.0 - 1.0;
    float radiusSq = dot(point, point);
    if (radiusSq > 1.0) discard;
    float dome = sqrt(max(0.0, 1.0 - radiusSq));
    float highlight = pow(max(0.0, 1.0 - length(point - vec2(-0.28, 0.28))), 6.0);
    color = min(vec3(1.0), color * (0.72 + dome * 0.36) + highlight * 0.16);
    alpha *= 1.0 - smoothstep(0.72, 1.0, radiusSq);
  }
  outColor = vec4(color, alpha);
}`;

const compile = (gl: WebGL2RenderingContext, type: number, source: string): WebGLShader => {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("ActivityUniverse2D: shader allocation failed");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    throw new Error(gl.getShaderInfoLog(shader) ?? "ActivityUniverse2D: shader compile failed");
  }
  return shader;
};

const backgroundRgb = (hex: string): [number, number, number] => {
  const value = hex.startsWith("#") ? hex.slice(1) : hex;
  const n = Number.parseInt(value.length === 3 ? value.split("").map((c) => c + c).join("") : value, 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

const packColors = (colors: Float32Array): Uint8Array => {
  const packed = new Uint8Array(colors.length);
  for (let i = 0; i < colors.length; i++) {
    packed[i] = Math.round(Math.max(0, Math.min(1, colors[i])) * 255);
  }
  return packed;
};

const pointInPolygon = (x: number, y: number, path: [number, number][]): boolean => {
  let inside = false;
  for (let i = 0, j = path.length - 1; i < path.length; j = i++) {
    const [xi, yi] = path[i];
    const [xj, yj] = path[j];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
};

export function ActivityUniverse2D({
  containerRef,
  positions,
  colors,
  links,
  morphTargets,
  morphStrength,
  ambientEnabled,
  reducedMotion,
  backgroundColor,
  onHandleReady,
}: Props): null {
  const onHandleReadyRef = useRef(onHandleReady);
  onHandleReadyRef.current = onHandleReady;
  const runtimeRef = useRef<{
    handle: ActivityUniverse2DHandle;
    setBackground: (color: string) => void;
  } | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const canvas = document.createElement("canvas");
    canvas.dataset.testid = "activity-universe-fast-canvas";
    canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;touch-action:none";
    container.appendChild(canvas);
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      powerPreference: "high-performance",
      preserveDrawingBuffer: false,
    });
    if (!gl) throw new Error("ActivityUniverse2D requires WebGL2");

    const program = gl.createProgram();
    if (!program) throw new Error("ActivityUniverse2D: program allocation failed");
    const vertex = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fragment = compile(gl, gl.FRAGMENT_SHADER, FRAGMENT);
    gl.attachShader(program, vertex);
    gl.attachShader(program, fragment);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) ?? "ActivityUniverse2D: program link failed");
    }
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);

    const vao = gl.createVertexArray();
    const positionBuffer = gl.createBuffer();
    const colorBuffer = gl.createBuffer();
    const targetBuffer = gl.createBuffer();
    const indexBuffer = gl.createBuffer();
    if (!vao || !positionBuffer || !colorBuffer || !targetBuffer || !indexBuffer) {
      throw new Error("ActivityUniverse2D: buffer allocation failed");
    }

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 4, gl.UNSIGNED_BYTE, true, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, targetBuffer);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    const centerLoc = gl.getUniformLocation(program, "uCenter");
    const viewportLoc = gl.getUniformLocation(program, "uViewport");
    const scaleLoc = gl.getUniformLocation(program, "uPixelsPerUnit");
    const sizeLoc = gl.getUniformLocation(program, "uPointSize");
    const morphMixLoc = gl.getUniformLocation(program, "uMorphMix");
    const ambientRotationLoc = gl.getUniformLocation(program, "uAmbientRotation");
    const ambientLoc = gl.getUniformLocation(program, "uAmbient");
    const opacityLoc = gl.getUniformLocation(program, "uOpacity");
    const pointPassLoc = gl.getUniformLocation(program, "uPointPass");
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);

    let currentPositions = positions;
    let currentTargets = positions;
    let currentColors = colors;
    let currentLinks = new Uint32Array(0);
    let selected = new Uint32Array(0);
    let hovered = new Uint32Array(0);
    let background = backgroundRgb(backgroundColor);
    let morphMix = 0;
    let morphGoal = 0;
    let ambient = false;
    let lastFrameMs = 0;
    let lastDrawSeconds = 0;
    let handlers: GraphEventHandlers = {
      onPointClick: () => {},
      onPointHover: () => {},
      onPointHoverEnd: () => {},
    };
    const view: ViewState = {
      centerX: 0,
      centerY: 0,
      baseScale: 1,
      zoom: 1,
      width: 1,
      height: 1,
    };

    const pixelsPerUnit = (): number => view.baseScale * view.zoom;
    const screenToSpace = ([x, y]: [number, number]): [number, number] => {
      const scale = pixelsPerUnit();
      return [
        view.centerX + (x - view.width / 2) / scale,
        view.centerY - (y - view.height / 2) / scale,
      ];
    };
    const spaceToScreen = ([x, y]: [number, number]): [number, number] => {
      const scale = pixelsPerUnit();
      return [
        (x - view.centerX) * scale + view.width / 2,
        (view.centerY - y) * scale + view.height / 2,
      ];
    };

    const fit = (): void => {
      if (currentPositions.length < 2) return;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (let i = 0; i < currentPositions.length; i += 2) {
        const x = currentPositions[i];
        const y = currentPositions[i + 1];
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
      view.centerX = (minX + maxX) / 2;
      view.centerY = (minY + maxY) / 2;
      view.baseScale = 0.86 * Math.min(
        view.width / Math.max(1e-6, maxX - minX),
        view.height / Math.max(1e-6, maxY - minY),
      );
      view.zoom = 1;
    };

    const uploadPositions = (next: Float32Array): void => {
      currentPositions = next;
      gl.bindBuffer(gl.ARRAY_BUFFER, positionBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, next, gl.DYNAMIC_DRAW);
    };
    const uploadColors = (next: Float32Array): void => {
      currentColors = next;
      gl.bindBuffer(gl.ARRAY_BUFFER, colorBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, packColors(next), gl.DYNAMIC_DRAW);
    };
    const uploadTargets = (next: Float32Array): void => {
      currentTargets = next;
      gl.bindBuffer(gl.ARRAY_BUFFER, targetBuffer);
      gl.bufferData(gl.ARRAY_BUFFER, next, gl.DYNAMIC_DRAW);
    };
    const uploadIndices = (indices: Uint32Array): void => {
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, indices, gl.DYNAMIC_DRAW);
    };

    const draw = (timestamp: number): void => {
      const elapsedMs = lastFrameMs > 0 ? timestamp - lastFrameMs : 16.67;
      lastFrameMs = timestamp;
      morphMix = advanceActivityMix(morphMix, morphGoal, elapsedMs, reducedMotion);
      if (Math.abs(morphGoal - morphMix) < 0.0001) morphMix = morphGoal;
      lastDrawSeconds = timestamp / 1000;
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.clearColor(background[0], background[1], background[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      gl.bindVertexArray(vao);
      gl.uniform2f(centerLoc, view.centerX, view.centerY);
      gl.uniform2f(viewportLoc, view.width, view.height);
      gl.uniform1f(scaleLoc, pixelsPerUnit());
      gl.uniform1f(morphMixLoc, morphMix);
      gl.uniform2f(
        ambientRotationLoc,
        Math.cos(lastDrawSeconds),
        Math.sin(lastDrawSeconds),
      );
      gl.uniform1f(ambientLoc, ambient ? 1 : 0);

      if (currentLinks.length > 0) {
        uploadIndices(currentLinks);
        gl.uniform1f(sizeLoc, 1);
        gl.uniform1f(opacityLoc, 0.22);
        gl.uniform1f(pointPassLoc, 0);
        gl.drawElements(gl.LINES, currentLinks.length, gl.UNSIGNED_INT, 0);
      }

      gl.uniform1f(sizeLoc, activityPointSize(view.zoom));
      gl.uniform1f(opacityLoc, selected.length > 0 ? 0.14 : 1);
      gl.uniform1f(pointPassLoc, 1);
      gl.drawArrays(gl.POINTS, 0, currentPositions.length / 2);

      if (selected.length > 0) {
        uploadIndices(selected);
        gl.uniform1f(sizeLoc, Math.min(9, activityPointSize(view.zoom) * 1.6));
        gl.uniform1f(opacityLoc, 1);
        gl.drawElements(gl.POINTS, selected.length, gl.UNSIGNED_INT, 0);
      }
      if (hovered.length > 0) {
        uploadIndices(hovered);
        gl.uniform1f(sizeLoc, 7);
        gl.uniform1f(opacityLoc, 1);
        gl.drawElements(gl.POINTS, 1, gl.UNSIGNED_INT, 0);
      }
      gl.bindVertexArray(null);
    };
    const scheduleDraw = createFrameDrawScheduler(
      draw,
      requestAnimationFrame,
      cancelAnimationFrame,
      () => ambient || morphMix !== morphGoal,
    );

    const currentPoint = (index: number): [number, number] | null => {
      const offset = index * 2;
      if (offset < 0 || offset + 1 >= currentPositions.length) return null;
      const x =
        currentPositions[offset] +
        (currentTargets[offset] - currentPositions[offset]) * morphMix;
      const y =
        currentPositions[offset + 1] +
        (currentTargets[offset + 1] - currentPositions[offset + 1]) * morphMix;
      if (!ambient) return [x, y];
      const [dx, dy] = activityAmbientOffset2(index, lastDrawSeconds);
      const scale = pixelsPerUnit();
      return [x + dx / scale, y + dy / scale];
    };

    const resize = (): void => {
      const width = Math.max(1, Math.round(container.clientWidth));
      const height = Math.max(1, Math.round(container.clientHeight));
      if (canvas.width === width && canvas.height === height) return;
      canvas.width = width;
      canvas.height = height;
      view.width = width;
      view.height = height;
      scheduleDraw();
    };

    uploadPositions(positions);
    uploadTargets(positions);
    uploadColors(colors);
    resize();
    fit();
    scheduleDraw.cancel();
    draw(performance.now());

    const handle: ActivityUniverse2DHandle = {
      setPointSet(nextPositions, nextColors) {
        const positionsChanged = nextPositions !== currentPositions;
        const colorsChanged = nextColors !== currentColors;
        if (positionsChanged) {
          uploadPositions(nextPositions);
          uploadTargets(nextPositions);
          morphMix = 0;
          morphGoal = 0;
        }
        if (colorsChanged) uploadColors(nextColors);
        if (!positionsChanged && !colorsChanged) return;
        selected = new Uint32Array(0);
        hovered = new Uint32Array(0);
        scheduleDraw();
      },
      setColors(next) {
        if (next === currentColors) return;
        uploadColors(next);
        scheduleDraw();
      },
      setLinks(next) {
        currentLinks = Uint32Array.from(next);
        scheduleDraw();
      },
      setEventHandlers(next) {
        handlers = next;
      },
      findPointsInPolygon(path) {
        if (path.length < 3) return [];
        const matches: number[] = [];
        for (let i = 0; i < currentPositions.length; i += 2) {
          const point = currentPoint(i / 2);
          if (!point) continue;
          const [x, y] = spaceToScreen(point);
          if (pointInPolygon(x, y, path)) matches.push(i / 2);
        }
        return matches;
      },
      screenToSpace,
      spaceToScreen,
      setSelectedIndices(indices) {
        selected = Uint32Array.from(indices);
        scheduleDraw();
      },
      setHoveredIndex(index) {
        hovered = index === null ? new Uint32Array(0) : Uint32Array.of(index);
        scheduleDraw();
      },
      focusPoint(index) {
        const point = currentPoint(index);
        if (!point) return;
        view.centerX = point[0];
        view.centerY = point[1];
        view.zoom = Math.max(view.zoom, 2.25);
        scheduleDraw();
      },
      captureView() {
        return { center: [view.centerX, view.centerY], zoom: view.zoom };
      },
      restoreView(next) {
        view.centerX = next.center[0];
        view.centerY = next.center[1];
        view.zoom = next.zoom;
        scheduleDraw();
      },
      resize,
      setMorphTarget(next) {
        if (next.length !== currentPositions.length || next === currentTargets) return;
        uploadTargets(next);
        scheduleDraw();
      },
      setMorphMix(next, durationMs) {
        morphGoal = Math.max(0, Math.min(1, next));
        if (durationMs <= 0 || reducedMotion) morphMix = morphGoal;
        lastFrameMs = 0;
        scheduleDraw();
      },
      getMorphMix() {
        return morphMix;
      },
      setAmbientEnabled(enabled) {
        if (ambient === enabled) return;
        ambient = enabled;
        lastFrameMs = 0;
        scheduleDraw();
      },
      getCurrentPosition(index) {
        return currentPoint(index);
      },
      getRenderState() {
        return { renderLinks: true, linkCount: currentLinks.length / 2 };
      },
    };
    runtimeRef.current = {
      handle,
      setBackground(color) {
        background = backgroundRgb(color);
        scheduleDraw();
      },
    };
    onHandleReadyRef.current(handle);

    let dragging = false;
    let moved = 0;
    let lastX = 0;
    let lastY = 0;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const screen: [number, number] = [event.clientX - rect.left, event.clientY - rect.top];
      zoomActivityView(view, screen, event.deltaY);
      scheduleDraw();
    };
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 && event.button !== 1) return;
      dragging = true;
      moved = 0;
      lastX = event.clientX;
      lastY = event.clientY;
      canvas.setPointerCapture(event.pointerId);
      if (event.button === 1) event.preventDefault();
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (!dragging) return;
      const dx = event.clientX - lastX;
      const dy = event.clientY - lastY;
      moved += Math.abs(dx) + Math.abs(dy);
      lastX = event.clientX;
      lastY = event.clientY;
      panActivityView(view, dx, dy);
      scheduleDraw();
    };
    const onPointerUp = (event: PointerEvent): void => {
      if (!dragging) return;
      dragging = false;
      canvas.releasePointerCapture(event.pointerId);
      if (moved < 6) handlers.onPointClick(undefined);
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    const observer = new ResizeObserver(resize);
    observer.observe(container);

    return () => {
      scheduleDraw.cancel();
      observer.disconnect();
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      gl.deleteBuffer(indexBuffer);
      gl.deleteBuffer(targetBuffer);
      gl.deleteBuffer(colorBuffer);
      gl.deleteBuffer(positionBuffer);
      gl.deleteVertexArray(vao);
      gl.deleteProgram(program);
      canvas.remove();
      runtimeRef.current = null;
    };
  }, [containerRef, reducedMotion]);

  useEffect(() => {
    runtimeRef.current?.handle.setPointSet(positions, colors);
  }, [positions, colors]);

  useEffect(() => {
    runtimeRef.current?.handle.setLinks(links);
  }, [links]);

  useEffect(() => {
    const handle = runtimeRef.current?.handle;
    if (!handle) return;
    handle.setMorphTarget(morphTargets ?? positions);
    handle.setMorphMix(morphTargets ? morphStrength / 100 : 0, reducedMotion ? 0 : 250);
  }, [morphTargets, morphStrength, positions, reducedMotion]);

  useEffect(() => {
    runtimeRef.current?.handle.setAmbientEnabled(ambientEnabled && !reducedMotion);
  }, [ambientEnabled, reducedMotion]);

  useEffect(() => {
    runtimeRef.current?.setBackground(backgroundColor);
  }, [backgroundColor]);

  return null;
}
