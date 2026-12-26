import { type PointerEvent, useEffect, useRef, useState } from 'react';
import type { PartModel } from '@/shared/components/model';
import type { EngineeringApi } from '@/shared/engineering/api';
import { loadMesh, placer } from '@/shared/library/model3d';
import { useServices } from '@/shared/services/context';
import { padOutline } from '@/shared/pcb/copper';
import type { Footprint } from '@/shared/shapes/model';
import { Button } from '@/shared/ui/controls';

/**
 * A small check view: does the model sit on its pads? It draws flat-shaded
 * triangles on a canvas. The 3D Studio will have a real renderer.
 */
const VIEWS = { angle: [-0.6, 0.95], top: [0, 0], side: [0, Math.PI / 2] } as const;
const LIGHT = [0.35, -0.5, 0.79] as const;

interface Scene {
  /** Placed on the board, millimetres, nine numbers for each triangle. */
  corners: Float32Array;
  total: number;
  size: number;
}

export function ModelView({ api, model, footprint }: { api: EngineeringApi; model: PartModel; footprint: Footprint | null }) {
  const { resources } = useServices();
  const [scene, setScene] = useState<Scene | null>(null);
  const [state, setState] = useState<{ kind: 'closed' | 'loading' } | { kind: 'problem'; text: string }>({ kind: 'closed' });
  const stop = useRef<AbortController | null>(null);
  // Another model, or leaving the page, drops the triangles and any work under way.
  useEffect(() => {
    setScene(null);
    setState({ kind: 'closed' });
    return () => stop.current?.abort();
  }, [model]);

  const open = () => {
    const { sha256 } = model;
    if (!sha256) return;
    const abort = new AbortController();
    stop.current = abort;
    setState({ kind: 'loading' });
    resources
      .run({ kind: 'render', priority: 'normal', signal: abort.signal }, async () => {
        const file = await api.library.model(sha256);
        if (!file) return setState({ kind: 'problem', text: 'The 3D file is not on this device.' });
        const mesh = loadMesh(file.data, file.format);
        if (!mesh.ok) return setState({ kind: 'problem', text: mesh.error });
        const { corners } = mesh.value;
        const limit = resources.budget().renderQuality === 'full' ? 30_000 : 6_000;
        const total = corners.length / 9;
        const step = Math.max(1, Math.ceil(total / limit));
        const put = placer(model);
        const placed = new Float32Array(Math.ceil(total / step) * 9);
        let size = 1;
        for (let t = 0, out = 0; t < total; t += step) {
          for (let c = 0; c < 3; c++) {
            const at = t * 9 + c * 3;
            const p = put({ x: corners[at]!, y: corners[at + 1]!, z: corners[at + 2]! });
            size = Math.max(size, Math.abs(p.x), Math.abs(p.y), Math.abs(p.z));
            placed.set([p.x, p.y, p.z], out);
            out += 3;
          }
        }
        if (!abort.signal.aborted) setScene({ corners: placed, total, size });
      })
      .catch(() => {
        if (!abort.signal.aborted) setState({ kind: 'problem', text: 'The model could not be shown.' });
      });
  };

  if (model.format === 'step') {
    return <p className="text-muted">This is a STEP file. It is stored, but showing it needs a converter that this version does not have.</p>;
  }
  if (!model.sha256) return <p className="text-warn">The file for this model is not here{model.originalPath ? `. It was called ${model.originalPath.split(/[\\/]/).at(-1)}` : ''}.</p>;
  if (scene) return <Canvas scene={scene} footprint={footprint} name={model.name} />;
  return state.kind === 'problem' ? (
    <p role="alert" className="text-danger">
      {state.text}
    </p>
  ) : (
    <Button onClick={open} disabled={state.kind === 'loading'}>
      {state.kind === 'loading' ? 'Opening the model…' : 'Show in 3D'}
    </Button>
  );
}

function Canvas({ scene, footprint, name }: { scene: Scene; footprint: Footprint | null; name: string }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [turn, setTurn] = useState<readonly [number, number]>(VIEWS.angle);
  const drag = useRef<{ x: number; y: number; from: readonly [number, number] } | null>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => canvas.current && paint(canvas.current, scene, footprint, turn));
    return () => cancelAnimationFrame(frame);
  }, [scene, footprint, turn]);
  const move = (e: PointerEvent) => {
    if (!drag.current) return;
    const { x, y, from } = drag.current;
    setTurn([from[0] + (e.clientX - x) / 120, Math.min(Math.PI / 2, Math.max(0, from[1] - (e.clientY - y) / 120))]);
  };
  const drawn = scene.corners.length / 9;
  return (
    <div className="space-y-2">
      <canvas
        ref={canvas}
        width={720}
        height={480}
        role="img"
        aria-label={`3D model ${name} on its footprint`}
        className="board w-full touch-none rounded-md bg-ground"
        onPointerDown={(e) => {
          drag.current = { x: e.clientX, y: e.clientY, from: turn };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={move}
        onPointerUp={() => (drag.current = null)}
        onPointerCancel={() => (drag.current = null)}
      />
      <div className="flex flex-wrap gap-2">
        <Button onClick={() => setTurn(VIEWS.angle)}>Angle</Button>
        <Button onClick={() => setTurn(VIEWS.top)}>From above</Button>
        <Button onClick={() => setTurn(VIEWS.side)}>From the side</Button>
      </div>
      <p className="text-sm text-muted">
        Drag to turn it. {drawn < scene.total ? `Simplified: ${drawn.toLocaleString()} of ${scene.total.toLocaleString()} triangles are drawn, so there are gaps.` : `${scene.total.toLocaleString()} triangles.`}
      </p>
    </div>
  );
}

function paint(canvas: HTMLCanvasElement, { corners, size }: Scene, footprint: Footprint | null, [spin, tilt]: readonly [number, number]): void {
  const g = canvas.getContext('2d');
  if (!g) return;
  const { width: W, height: H } = canvas;
  const reachOfPads = footprint?.pads.reduce((most, p) => Math.max(most, Math.abs(p.position.x) + p.width / 2, Math.abs(p.position.y) + p.height / 2), 0) ?? 0;
  const scale = (H * 0.42) / Math.max(size, reachOfPads / 1e6);
  const [cs, sn, ct, st] = [Math.cos(spin), Math.sin(spin), Math.cos(tilt), Math.sin(tilt)];
  const project = (x: number, y: number, z: number): [number, number, number] => {
    const [rx, ry] = [x * cs - y * sn, x * sn + y * cs];
    return [W / 2 + rx * scale, H / 2 + (ry * ct - z * st) * scale, ry * st + z * ct];
  };
  g.fillStyle = '#121415';
  g.fillRect(0, 0, W, H);
  for (const pad of footprint?.pads ?? []) {
    const { points, radius } = padOutline(pad);
    g.beginPath();
    for (const p of points) {
      const [x, y] = project(p.x / 1e6, p.y / 1e6, 0);
      g.lineTo(x, y);
    }
    g.closePath();
    g.fillStyle = g.strokeStyle = '#e2b966';
    g.lineJoin = 'round';
    g.lineWidth = Math.max(1, (radius / 1e6) * 2 * scale * Math.max(ct, 0.15));
    g.fill();
    g.stroke();
  }
  const count = corners.length / 9;
  const flat = new Float32Array(count * 6);
  const depth = new Float32Array(count);
  const shade = new Float32Array(count);
  for (let t = 0; t < count; t++) {
    const p = corners.subarray(t * 9, t * 9 + 9);
    for (let c = 0; c < 3; c++) {
      const [x, y, d] = project(p[c * 3]!, p[c * 3 + 1]!, p[c * 3 + 2]!);
      flat[t * 6 + c * 2] = x;
      flat[t * 6 + c * 2 + 1] = y;
      depth[t]! += d / 3;
    }
    const [ax, ay, az, bx, by, bz] = [p[3]! - p[0]!, p[4]! - p[1]!, p[5]! - p[2]!, p[6]! - p[0]!, p[7]! - p[1]!, p[8]! - p[2]!];
    const n = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx];
    // Files disagree about which side is out, so both sides are lit.
    shade[t] = Math.abs(n[0]! * LIGHT[0] + n[1]! * LIGHT[1] + n[2]! * LIGHT[2]) / (Math.hypot(...n) || 1);
  }
  // Far triangles first, so near ones cover them.
  for (const t of Uint32Array.from({ length: count }, (_, i) => i).sort((a, b) => depth[a]! - depth[b]!)) {
    const light = Math.round(60 + shade[t]! * 130);
    g.fillStyle = g.strokeStyle = `rgb(${light},${light + 6},${light + 10})`;
    g.lineWidth = 0.5;
    g.beginPath();
    g.moveTo(flat[t * 6]!, flat[t * 6 + 1]!);
    g.lineTo(flat[t * 6 + 2]!, flat[t * 6 + 3]!);
    g.lineTo(flat[t * 6 + 4]!, flat[t * 6 + 5]!);
    g.closePath();
    g.fill();
    g.stroke();
  }
}
