import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { Color, DirectionalLight, HemisphereLight, Plane, PMREMGenerator, Raycaster, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { Point } from '@/shared/core/geometry';
import type { EngineeringApi } from '@/shared/engineering/api';
import type { ProjectDocument } from '@/shared/project/model';
import type { DeviceResourceManager } from '@/shared/resources/manager';
import { BoardScene, type BoardView, distanceToFit, type Quality, type Target } from './boardScene';
import { ModelShelf, type ModelState } from './models';

/** For the performance test. Here, so that Three.js stays in this one file. */
export { measure } from './measure';

/**
 * The only file the studio loads Three.js through. It draws the project and
 * reports what the person touched. It saves nothing itself: moves come out of
 * `onMove` and go through the engineering API like any other edit.
 */
export type CameraPreset = 'top' | 'bottom' | 'isometric' | 'front' | 'fit';
/** `spot` moves in on one place instead of the whole board. */
export type CameraAsk = { preset: CameraPreset; spot?: Point };
export interface View3DProps {
  api: EngineeringApi;
  resources: DeviceResourceManager;
  project: ProjectDocument;
  view: BoardView;
  selected: string | null;
  /** Nanometres. Zero moves freely. */
  grid: number;
  /** Where the board is sliced open, from 0 to 1 across it. Null when whole. */
  cut: { axis: 'x' | 'y'; at: number } | null;
  /** A new object each time, so the same view can be asked for twice. */
  camera: CameraAsk;
  /** Ringed on the board. */
  mark: Point | null;
  quality: Quality;
  /** The sharpest picture allowed, in dots for each point of the screen. */
  sharpest: number;
  /** Heavy work is running: draw less for now. Unlike `quality`, this changes without starting the picture again. */
  eased: boolean;
  /** The page is hidden: draw nothing. */
  paused: boolean;
  still: boolean;
  onPick(target: Target | null): void;
  onMove(componentId: string, position: Point): boolean;
  onTurn(componentId: string, degrees: number): void;
  onDrag(position: Point | null): void;
  onModels(states: Readonly<Record<string, ModelState>>): void;
  onLost(): void;
  onRestored(): void;
  /** The renderer has started, so it is worth keeping. */
  onReady(): void;
}

const FOV = 32;
const FROM: Record<Exclude<CameraPreset, 'fit'>, Vector3> = {
  // A hair off straight down keeps the board's top edge at the top.
  top: new Vector3(0, -0.0005, 1),
  bottom: new Vector3(0, -0.0005, -1),
  isometric: new Vector3(0.62, -1, 0.95),
  front: new Vector3(0, -1, 0.16),
};
/** A tap may wander this far and still be a tap. */
const TAP = 9;
/** Dots to try around a finger that just missed. */
const AROUND = [[11, 0], [-11, 0], [0, 11], [0, -11], [8, 8], [-8, 8], [8, -8], [-8, -8]] as const;

export default function View3D(props: View3DProps) {
  const frame = useRef<HTMLDivElement>(null);
  const { quality, paused, sharpest, eased } = props;
  return (
    <div
      ref={frame}
      data-testid="board-view"
      data-quality={quality}
      data-eased={eased || undefined}
      role="application"
      aria-label="3D view of the board. Arrow keys move the selected part, and R turns it."
      tabIndex={0}
      className="size-full touch-none select-none"
      onKeyDown={(e) => {
        if (e.altKey || e.ctrlKey || e.metaKey || !onKey(props, e.key)) return;
        e.preventDefault();
      }}
    >
      <Canvas
        // How a picture is smoothed is fixed when it starts, so another quality is another picture.
        key={quality}
        frameloop={paused ? 'never' : 'demand'}
        dpr={quality === 'full' && !eased ? [1, sharpest] : 1}
        shadows={quality === 'full' ? 'percentage' : false}
        gl={{ antialias: quality === 'full', alpha: false, powerPreference: quality === 'full' ? 'high-performance' : 'low-power' }}
        camera={{ fov: FOV, near: 1, far: 4000, position: [60, -90, 90], up: [0, 0, 1] }}
        onCreated={({ gl }) => {
          const canvas = gl.domElement;
          // Asking each shader whether it is well makes the page wait for the graphics chip. Tests look at the picture instead.
          gl.debug.checkShaderErrors = import.meta.env.DEV;
          props.onReady();
          canvas.addEventListener('webglcontextlost', (e) => {
            // Asks the browser to give the picture back when it can.
            e.preventDefault();
            // Closing the view also ends its context. Nobody needs to hear about that.
            if (canvas.isConnected) props.onLost();
          });
          canvas.addEventListener('webglcontextrestored', () => canvas.isConnected && props.onRestored());
        }}
      >
        <Stage {...props} frame={frame} />
      </Canvas>
    </div>
  );
}

/** The same moves without a pointer. True when the key was used. */
function onKey({ project, selected, grid, onMove, onTurn, onPick }: View3DProps, key: string): boolean {
  if (key === 'Escape') {
    onPick(null);
    return true;
  }
  const placed = project.pcb.footprints.find((f) => f.componentId === selected);
  if (!placed || placed.locked) return false;
  const step = grid || 100_000;
  const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[key];
  if (by) onMove(placed.componentId, { x: placed.position.x + by[0]! * step, y: placed.position.y + by[1]! * step });
  else if (key === 'r' || key === 'R') onTurn(placed.componentId, key === 'r' ? 90 : -90);
  else return false;
  return true;
}

function Stage(props: View3DProps & { frame: RefObject<HTMLDivElement | null> }) {
  const { api, resources, project, view, selected, cut, camera: asked, mark, quality, still, frame, eased, sharpest } = props;
  const { gl, scene, camera, size, invalidate } = useThree();
  const latest = useRef(props);
  latest.current = props;
  const [loaded, setLoaded] = useState(0);

  /** On a phone that is saving power or busy, at most 30 pictures a second. */
  const redraw = useMemo(() => {
    let last = 0;
    let waiting: ReturnType<typeof setTimeout> | null = null;
    return () => {
      // Asked each time, because this function must stay the same one while a finger is dragging.
      if (quality === 'full' && !latest.current.eased) return invalidate();
      if (waiting) return;
      waiting = setTimeout(() => {
        waiting = null;
        last = performance.now();
        invalidate();
      }, Math.max(0, 33 - (performance.now() - last)));
    };
  }, [quality, invalidate]);

  const shelf = useMemo(() => new ModelShelf(api, resources, quality, () => setLoaded((n) => n + 1)), [api, resources, quality]);
  const board = useMemo(() => new BoardScene(quality, shelf.get), [quality, shelf]);
  const controls = useMemo(() => new OrbitControls(camera), [camera]);

  useEffect(() => {
    scene.add(board.root);
    return () => {
      scene.remove(board.root);
      board.dispose();
      shelf.dispose();
    };
  }, [scene, board, shelf]);

  // Light and surroundings.
  useEffect(() => {
    scene.background = new Color('#15191c');
    const key = new DirectionalLight('#ffffff', quality === 'full' ? 1.9 : 2.1);
    key.position.set(40, -55, 110);
    const sky = new HemisphereLight('#f4f8ff', '#4a4640', quality === 'full' ? 0.35 : 1.3);
    // From behind and below, so the back of the board is not a silhouette.
    const fill = new DirectionalLight('#dfe9ff', 1.1);
    fill.position.set(-50, 45, -100);
    scene.add(key, sky, fill);
    let release = () => {};
    if (quality === 'full') {
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      key.shadow.bias = -0.0004;
      key.shadow.normalBias = 0.05;
      const maker = new PMREMGenerator(gl);
      const room = new RoomEnvironment();
      const around = maker.fromScene(room, 0.04, 0.1, 100, { size: 128 });
      scene.environment = around.texture;
      scene.environmentIntensity = 0.42;
      room.dispose();
      maker.dispose();
      release = () => {
        scene.environment = null;
        around.dispose();
      };
    }
    scene.userData.key = key;
    return () => {
      scene.remove(key, sky, fill);
      fill.dispose();
      key.dispose();
      sky.dispose();
      release();
    };
  }, [gl, scene, quality]);

  useEffect(() => {
    board.setProject(project);
    const key = scene.userData.key as DirectionalLight | undefined;
    if (key?.castShadow) {
      // One shadow picture stretched over the whole board, and no further.
      const reach = Math.hypot(board.size.width, board.size.depth) / 2 + 8;
      Object.assign(key.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 400 });
      key.position.set(40, -55, 110).normalize().multiplyScalar(reach + 90);
      key.shadow.camera.updateProjectionMatrix();
    }
    const states: Record<string, ModelState> = {};
    for (const placed of project.pcb.footprints) {
      const drawn = board.drawnAs(placed.componentId);
      const state = drawn && shelf.stateOf(drawn.part);
      if (state) states[placed.componentId] = state;
    }
    latest.current.onModels(states);
    invalidate();
  }, [board, shelf, scene, project, loaded, invalidate]);
  useEffect(() => {
    board.setView(view);
    invalidate();
  }, [board, view, project, loaded, invalidate]);
  useEffect(() => {
    board.select(selected);
    invalidate();
  }, [board, selected, project, loaded, invalidate]);
  useEffect(() => {
    board.mark(mark);
    invalidate();
  }, [board, mark, project, loaded, invalidate]);
  // While other work is heavy, shadows are drawn again only when something in the picture changes.
  useEffect(() => {
    gl.shadowMap.autoUpdate = !eased;
    gl.shadowMap.needsUpdate = true;
    invalidate();
  }, [gl, eased, invalidate]);
  useEffect(() => {
    gl.shadowMap.needsUpdate = true;
  }, [gl, project, view, selected, cut, loaded]);
  // Sharper shadows where the profile allows a sharper picture.
  useEffect(() => {
    const key = scene.userData.key as DirectionalLight | undefined;
    if (!key?.castShadow) return;
    const dots = sharpest > 2 ? 2048 : 1024;
    if (key.shadow.mapSize.x === dots) return;
    key.shadow.mapSize.set(dots, dots);
    key.shadow.map?.dispose();
    key.shadow.map = null;
    gl.shadowMap.needsUpdate = true;
    invalidate();
  }, [gl, scene, sharpest, quality, invalidate]);
  useEffect(() => {
    const { width, depth } = board.size;
    // Keeps the left or far part, and opens the near side to the camera.
    gl.clippingPlanes = !cut ? [] : cut.axis === 'x' ? [new Plane(new Vector3(-1, 0, 0), (cut.at - 0.5) * width)] : [new Plane(new Vector3(0, 1, 0), (cut.at - 0.5) * depth)];
    invalidate();
  }, [gl, board, cut, project, invalidate]);

  // The camera.
  const goal = useRef<{ position: Vector3; target: Vector3; from: Vector3; aim: Vector3; start: number } | null>(null);
  const aspect = size.width / Math.max(1, size.height);
  const framed = useRef(false);
  const exploded = useRef(view.exploded);
  exploded.current = view.exploded;
  useEffect(() => {
    const { width, depth } = board.size;
    const from = asked.preset === 'fit' ? camera.position.clone().sub(controls.target).normalize() : FROM[asked.preset].clone().normalize();
    const height = board.heightFor(exploded.current);
    // A single spot is shown with some of the board around it, but never from further away than all of it.
    const reach = asked.spot ? { width: Math.min(width + 2, 26), depth: Math.min(depth + 2, 26), height } : { width: width + 2, depth: depth + 2, height };
    const position = from.multiplyScalar(distanceToFit(from, reach, FOV, aspect));
    const target = asked.spot ? new Vector3(...board.toScene(asked.spot), 0) : new Vector3();
    if (still || !framed.current) {
      camera.position.copy(position).add(target);
      controls.target.copy(target);
      controls.update();
    } else goal.current = { position, target, from: camera.position.clone(), aim: controls.target.clone(), start: performance.now() };
    framed.current = true;
    invalidate();
    // A new board size or shape of screen does not move the camera by itself; only asking does.
    // The first picture waits for a real size.
  }, [asked, board, camera, controls, invalidate, still, aspect > 0 && size.width > 1]);
  useFrame(() => {
    const move = goal.current;
    if (move) {
      const t = Math.min(1, (performance.now() - move.start) / 320);
      const ease = 1 - (1 - t) ** 3;
      // Travels around the board, not through it.
      const [a, b] = [move.from.clone().sub(move.aim), move.position];
      const far = a.length() + (b.length() - a.length()) * ease;
      camera.position.copy(t === 1 ? b : a.normalize().lerp(b.clone().normalize(), ease).normalize().multiplyScalar(far));
      controls.target.copy(move.aim).lerp(move.target, ease);
      camera.position.add(controls.target);
      if (t === 1) goal.current = null;
      else invalidate();
      controls.update();
    }
    const box = frame.current;
    if (box) {
      const { x, y, z } = camera.position;
      Object.assign(box.dataset, { camera: [x, y, z].map((v) => v.toFixed(2)).join(' '), calls: String(gl.info.render.calls), triangles: String(gl.info.render.triangles), geometries: String(gl.info.memory.geometries), textures: String(gl.info.memory.textures), held: String(board.held) });
    }
  });

  // Touch: a finger on the selected part moves it. Anything else belongs to the camera.
  useEffect(() => {
    const canvas = gl.domElement;
    const box = frame.current;
    if (!box) return;
    controls.connect(canvas);
    controls.enableDamping = false;
    controls.minDistance = 4;
    controls.maxDistance = 1500;
    controls.addEventListener('change', redraw);
    controls.addEventListener('start', () => (goal.current = null));

    const ray = new Raycaster();
    const aim = (e: { clientX: number; clientY: number }, dx = 0, dy = 0) => {
      const r = canvas.getBoundingClientRect();
      ray.setFromCamera(new Vector2(((e.clientX + dx - r.left) / r.width) * 2 - 1, 1 - ((e.clientY + dy - r.top) / r.height) * 2), camera);
      return ray;
    };
    const find = (e: PointerEvent): Target | null => {
      const straight = board.pick(aim(e));
      if (straight?.kind === 'part') return straight;
      const nearby = AROUND.map(([x, y]) => board.pick(aim(e, x, y)));
      return straight ?? nearby.find((t) => t?.kind === 'part') ?? nearby.find((t) => t) ?? null;
    };
    const down = new Map<number, { x: number; y: number }>();
    let drag: { id: number; componentId: string; plane: Plane; offset: Vector3; origin: Point; to: Point | null } | null = null;
    let tap: { id: number; at: number } | null = null;
    const onPlane = (e: PointerEvent, plane: Plane) => aim(e).ray.intersectPlane(plane, new Vector3());
    const cancel = () => {
      if (!drag) return;
      drag = null;
      board.preview(null);
      latest.current.onDrag(null);
      invalidate();
    };

    const press = (e: PointerEvent) => {
      down.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (down.size > 1) {
        tap = null;
        // A second finger means the person wants the camera after all.
        if (drag) {
          cancel();
          e.stopPropagation();
        }
        return;
      }
      tap = { id: e.pointerId, at: performance.now() };
      const { selected: id, project: doc } = latest.current;
      const placed = doc.pcb.footprints.find((f) => f.componentId === id);
      if (e.button !== 0 || !placed || placed.locked) return;
      const under = find(e);
      if (under?.kind !== 'part' || under.componentId !== id) return;
      const plane = new Plane(new Vector3(0, 0, 1), -board.dragHeight);
      const at = onPlane(e, plane);
      if (!at) return;
      // OrbitControls never sees this finger, so the camera stays put.
      e.stopPropagation();
      box.setPointerCapture(e.pointerId);
      const start = board.toBoard(at);
      drag = { id: e.pointerId, componentId: placed.componentId, plane, offset: new Vector3(placed.position.x - start.x, placed.position.y - start.y), origin: placed.position, to: null };
    };
    const move = (e: PointerEvent) => {
      const from = down.get(e.pointerId);
      const far = from ? Math.hypot(e.clientX - from.x, e.clientY - from.y) : 0;
      if (tap?.id === e.pointerId && far > TAP) tap = null;
      if (drag?.id !== e.pointerId) return;
      e.stopPropagation();
      if (!drag.to && far <= TAP) return;
      const at = onPlane(e, drag.plane);
      if (!at) return;
      const { grid } = latest.current;
      const p = board.toBoard(at);
      const snap = (v: number) => (grid > 0 ? Math.round(v / grid) * grid : Math.round(v));
      const to = { x: snap(p.x + drag.offset.x), y: snap(p.y + drag.offset.y) };
      if (drag.to?.x === to.x && drag.to.y === to.y) return;
      drag.to = to;
      board.preview(to);
      latest.current.onDrag(to);
      redraw();
    };
    const lift = (e: PointerEvent) => {
      down.delete(e.pointerId);
      if (drag?.id === e.pointerId) {
        e.stopPropagation();
        const { componentId, to, origin } = drag;
        drag = null;
        latest.current.onDrag(null);
        const moved = to && (to.x !== origin.x || to.y !== origin.y);
        // Refused or unchanged: back where it was.
        if (!moved || !latest.current.onMove(componentId, to)) board.preview(null);
        invalidate();
      } else if (tap?.id === e.pointerId && performance.now() - tap.at < 600) latest.current.onPick(find(e));
      tap = null;
    };
    const drop = (e: PointerEvent) => {
      down.delete(e.pointerId);
      tap = null;
      if (drag?.id === e.pointerId) cancel();
    };
    // Before the canvas hears about it.
    const early = { capture: true };
    box.addEventListener('pointerdown', press, early);
    box.addEventListener('pointermove', move, early);
    box.addEventListener('pointerup', lift, early);
    box.addEventListener('pointercancel', drop, early);
    return () => {
      box.removeEventListener('pointerdown', press, early);
      box.removeEventListener('pointermove', move, early);
      box.removeEventListener('pointerup', lift, early);
      box.removeEventListener('pointercancel', drop, early);
      controls.removeEventListener('change', redraw);
      controls.dispose();
    };
  }, [gl, camera, controls, board, frame, redraw, invalidate]);
  return null;
}
