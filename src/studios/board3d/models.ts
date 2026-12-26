import { Box3, type BufferGeometry, Group, Light, type Material, Matrix4, Mesh, type Object3D, type Texture } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type { PartModel } from '@/shared/components/model';
import type { EngineeringApi } from '@/shared/engineering/api';
import { inspectModel, placer } from '@/shared/library/model3d';
import type { DeviceResourceManager } from '@/shared/resources/manager';
import type { PlacedPart } from './boardItems';
import type { Quality } from './boardScene';

/** Library models are detailed. Past this, a phone that is saving power gets the generated shape instead. */
const MOST_TRIANGLES = { full: 400_000, reduced: 20_000 } as const;

export type ModelState = { kind: 'loading' } | { kind: 'shown' } | { kind: 'not_shown'; reason: string };

/** The model a part would show, or null when it names none. */
export const modelOf = (part: Pick<PlacedPart, 'package'>): PartModel | null => part.package?.models?.find((m) => m.format !== 'step') ?? part.package?.models?.[0] ?? null;

/** glTF is in metres with Y up. The scene is in millimetres with Z up. */
const FROM_GLTF = new Matrix4().set(1000, 0, 0, 0, 0, 0, -1000, 0, 0, 1000, 0, 0, 0, 0, 0, 1);

/** The part's own scale, turn and offset, as a scene matrix. The shared `placer` works with Y down the board. */
export function modelMatrix(model: Pick<PartModel, 'scale' | 'rotation' | 'offset'>): Matrix4 {
  const put = placer(model);
  const at = (x: number, y: number, z: number) => {
    const p = put({ x, y: -y, z });
    return [p.x, -p.y, p.z] as const;
  };
  const o = at(0, 0, 0);
  const [x, y, z] = [at(1, 0, 0), at(0, 1, 0), at(0, 0, 1)].map((p) => p.map((v, i) => v - o[i]!)) as [number[], number[], number[]];
  return new Matrix4().set(x[0]!, y[0]!, z[0]!, o[0], x[1]!, y[1]!, z[1]!, o[1], x[2]!, y[2]!, z[2]!, o[2], 0, 0, 0, 1).multiply(FROM_GLTF);
}

/**
 * Opens library models when a part on the board needs one. Each file is read
 * once, checked again before it is opened, and freed when the view closes.
 */
export class ModelShelf {
  private readonly files = new Map<string, { state: ModelState; scene: Object3D | null }>();
  private stop = new AbortController();

  constructor(
    private readonly api: Pick<EngineeringApi, 'library'>,
    private readonly resources: DeviceResourceManager,
    private readonly quality: Quality,
    private readonly onChange: () => void,
  ) {}

  /** Null while it loads and when it cannot be shown, so the generated shape stands in. */
  readonly get = (part: PlacedPart): Object3D | null => {
    const model = modelOf(part);
    if (!model) return null;
    const scene = this.file(model).scene;
    if (!scene) return null;
    const placed = new Group();
    placed.add(scene.clone(true));
    placed.matrixAutoUpdate = false;
    placed.matrix.copy(modelMatrix(model));
    const holder = new Group();
    holder.add(placed);
    return holder;
  };

  stateOf(part: Pick<PlacedPart, 'package'>): ModelState | null {
    const model = modelOf(part);
    return model && this.file(model).state;
  }

  private file(model: PartModel): { state: ModelState; scene: Object3D | null } {
    const refuse = (reason: string) => ({ state: { kind: 'not_shown' as const, reason }, scene: null });
    if (model.format === 'step') return refuse('It is a STEP file, which this version cannot draw.');
    if (!model.sha256) return refuse('Its file is not on this device.');
    const known = this.files.get(model.sha256);
    if (known) return known;
    const entry: { state: ModelState; scene: Object3D | null } = { state: { kind: 'loading' }, scene: null };
    this.files.set(model.sha256, entry);
    const { signal } = this.stop;
    void this.load(model.sha256, model.name)
      .then((result) => Object.assign(entry, result))
      .catch(() => Object.assign(entry, refuse('Its file could not be opened.')))
      .then(() => {
        if (signal.aborted) free(entry.scene);
        else this.onChange();
      });
    return entry;
  }

  private load(sha256: string, name: string): Promise<{ state: ModelState; scene: Object3D | null }> {
    return this.resources.run({ kind: 'render', priority: 'normal', signal: this.stop.signal }, async (signal) => {
      const refuse = (reason: string) => ({ state: { kind: 'not_shown' as const, reason }, scene: null });
      const file = await this.api.library.model(sha256);
      if (!file || signal.aborted) return refuse('Its file is not on this device.');
      // Untrusted: the same check as at import, so nothing that points outside itself or lies about its size is opened.
      const checked = inspectModel(file.data, `${name}.${file.format}`);
      if (!checked.ok) return refuse(checked.error);
      if (checked.value.noPreview) return refuse(checked.value.noPreview);
      if (checked.value.triangles > MOST_TRIANGLES[this.quality]) {
        return refuse(this.quality === 'reduced' ? 'It is very detailed, so it is left out while 3D quality is reduced.' : 'It has too many triangles to draw here.');
      }
      const { scene } = await new GLTFLoader().parseAsync(file.data.slice().buffer, '');
      // A model brings a shape. Its lights would change the whole board.
      const lights: Object3D[] = [];
      scene.traverse((o) => {
        if (o instanceof Light) lights.push(o);
        if (o instanceof Mesh) for (const m of [o.material].flat() as Material[]) m.userData.opacity = m.opacity;
      });
      for (const light of lights) light.removeFromParent();
      if (new Box3().setFromObject(scene).isEmpty()) {
        free(scene);
        return refuse('It has no visible surfaces.');
      }
      return { state: { kind: 'shown' as const }, scene };
    });
  }

  dispose(): void {
    this.stop.abort();
    // React may close and reopen a view while developing, so the shelf can be used again.
    this.stop = new AbortController();
    for (const { scene } of this.files.values()) free(scene);
    this.files.clear();
  }
}

function free(scene: Object3D | null): void {
  scene?.traverse((o) => {
    if (!(o instanceof Mesh)) return;
    (o.geometry as BufferGeometry).dispose();
    for (const material of [o.material].flat() as Material[]) {
      for (const value of Object.values(material)) if ((value as Texture | null)?.isTexture) (value as Texture).dispose();
      material.dispose();
    }
  });
}
