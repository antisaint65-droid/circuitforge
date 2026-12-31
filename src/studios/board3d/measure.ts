import { Color, DirectionalLight, HemisphereLight, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import type { DrawingTest } from '@/shared/studio/contract';
import { BoardScene } from './boardScene';
import { DEFAULT_LOOK, viewOf } from './state';

/** The board as the 3D Studio draws it, without anyone touching it. Reflections are left out. */
export const measure: DrawingTest = async (box, project, { frames, mostMs, pixelRatio, quality, signal }) => {
  const [width, height] = [Math.max(1, box.clientWidth), Math.max(1, box.clientHeight)];
  const renderer = new WebGLRenderer({ antialias: quality === 'full', powerPreference: quality === 'full' ? 'high-performance' : 'low-power' });
  const board = new BoardScene(quality);
  try {
    renderer.setPixelRatio(pixelRatio);
    renderer.setSize(width, height);
    renderer.debug.checkShaderErrors = false;
    box.append(renderer.domElement);
    const scene = new Scene();
    scene.background = new Color('#15191c');
    const camera = new PerspectiveCamera(35, width / height, 1, 4000);
    camera.up.set(0, 0, 1);
    const before = performance.now();
    board.setProject(project);
    board.setView(viewOf(DEFAULT_LOOK));
    scene.add(board.root);
    const size = board.size;
    const reach = Math.hypot(size.width, size.depth) / 2 + 8;
    const key = new DirectionalLight('#ffffff', 1.9);
    key.position.set(40, -55, 110).normalize().multiplyScalar(reach + 90);
    scene.add(key, new HemisphereLight('#f4f8ff', '#4a4640', 0.9));
    if (quality === 'full') {
      renderer.shadowMap.enabled = true;
      key.castShadow = true;
      key.shadow.mapSize.set(1024, 1024);
      Object.assign(key.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: 400 });
    }
    // Reading one dot back makes the page wait until the picture is really finished.
    const dot = new Uint8Array(4);
    const gl = renderer.getContext();
    const draw = (turn: number) => {
      const angle = turn * Math.PI * 2;
      camera.position.set(Math.cos(angle) * reach * 2.2, Math.sin(angle) * reach * 2.2, reach * 1.6);
      camera.lookAt(0, 0, 0);
      renderer.render(scene, camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, dot);
    };
    draw(0);
    const buildMs = performance.now() - before;
    const frameMs: number[] = [];
    const until = performance.now() + mostMs;
    for (let i = 1; i <= frames && (i <= 3 || performance.now() < until); i++) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
      signal.throwIfAborted();
      const start = performance.now();
      draw(i / frames);
      frameMs.push(performance.now() - start);
    }
    key.dispose();
    return { buildMs, frameMs };
  } finally {
    board.dispose();
    renderer.dispose();
    // Phones allow only a few of these. Without this it lingers until the browser tidies up.
    renderer.forceContextLoss();
    renderer.domElement.remove();
  }
};
