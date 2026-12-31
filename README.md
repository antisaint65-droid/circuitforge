# CircuitForge

A mobile-first electronics engineering platform: one Hub, six studios, one shared project.

**Status: Phase 8A, infrastructure for simulation. There is no simulator yet.** The Hub, project workspace, engineering core, design checks, Component Library, Schematic Studio and 3D PCB Studio work. The other three studios are labelled placeholders. See [docs/STATUS.md](docs/STATUS.md).

## Run it

Needs Node 22.12 or newer.

```sh
npm install
npm run dev        # development server
npm test           # unit and architecture tests
npm run check      # everything CI runs, except installing the browser
npm run build      # type-check, production build, service worker
npx playwright install chromium
npm run test:e2e   # browser tests against the build
```

After changing `package.json`, refresh the lockfile. See [docs/BUILD_AND_DEPLOY.md](docs/BUILD_AND_DEPLOY.md).

## No computer? Let GitHub build it

GitHub runs every check and publishes the app at <https://antisaint65-droid.github.io/circuitforge/>. The steps are in [docs/BUILD_AND_DEPLOY.md](docs/BUILD_AND_DEPLOY.md).

## Find your way around

| Folder | What is in it |
|---|---|
| `src/app` | Start-up, wiring, navigation shell |
| `src/hub` | Hub, project and settings screens |
| `src/studios/*` | One self-contained module per studio, each with a README |
| `src/shared` | Data models and services every studio uses |
| `tests` | Architecture and browser tests; unit tests sit beside the code |
| `tests/fixtures/kicad` | KiCad demo files under their own licence (CC BY-SA 4.0), used only by tests |
| `docs` | [Architecture](docs/ARCHITECTURE.md), [releases](docs/RELEASES.md), [AC voltage requirement](docs/AC_VOLTAGE.md), [simulation](docs/SIMULATION.md), [measuring speed](docs/BENCHMARKING.md), [engineering API](docs/ENGINEERING_API.md), [data model](docs/DATA_MODEL.md), [component library](docs/COMPONENT_LIBRARY.md), [schematic studio](docs/SCHEMATIC_STUDIO.md), [KiCad](docs/KICAD.md), [guardrails](docs/GUARDRAILS.md), [electrical rules](docs/ELECTRICAL_RULES.md), [build and deploy](docs/BUILD_AND_DEPLOY.md), [dependencies](docs/DEPENDENCIES.md), [status and roadmap](docs/STATUS.md) |
