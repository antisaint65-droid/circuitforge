# Dependencies

Phase 5 pinned `three` 0.188.0 and `@react-three/fiber` 9.8.2 exactly, and added `@types/three` 0.188.0 for the compiler. Nothing else has been added, removed or upgraded since Phase 1.

## Runtime

| Package | Why |
|---|---|
| `react`, `react-dom` | The UI. Held to 19.2.x: React Three Fiber supports React only up to a stated version, so upgrade the two together. |
| `zustand` | Small stores that can be created per service or studio and tested without React. |
| `three`, `@react-three/fiber` | 3D rendering, only in the 3D Studio and only downloaded when a board is first opened. Upgrade them together with `@types/three`. React Three Fiber 9.8.2 still uses `THREE.Clock`, which prints one deprecation notice. |

## Build and test

| Package | Why |
|---|---|
| `vite`, `@vitejs/plugin-react` | Development server and production build |
| `tailwindcss`, `@tailwindcss/vite` | Styling from one set of design tokens |
| `typescript`, `@types/*` | Strict type-checking |
| `vitest` | Unit and architecture tests |
| `@playwright/test` | Tests in a real browser: storage, workers, offline |

## Written here instead

| Instead of | Reason |
|---|---|
| `@react-three/drei` | It brings about 20 packages, for video, face tracking and text. Orbit controls, the GLB loader and the reflections come with `three`. |
| A router | Five routes; about 40 lines with tests |
| An IndexedDB wrapper | The storage port needs four methods |
| A schema library such as Zod | About 100 lines cover what the models use. Switch if they need unions, transforms or richer errors; only `core/schema.ts` and the `model.ts` files would change. |
| A PWA plugin | One script lists the built files |
| A KiCad or glTF library | The parts of each format in use are small, and reading untrusted files in our own strict code keeps the limits ours |
| Web fonts, icon set | Nothing extra to download or to be missing offline |

## Deferred

| Package | When |
|---|---|
| `@capacitor/core`, `@capacitor/cli`, `@capacitor/android` | First native build |
| A WebAssembly circuit solver | Test Bench phase; check its licence first |
