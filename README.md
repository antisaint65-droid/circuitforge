# CircuitForge

A mobile-first electronics engineering platform: one Hub, six studios, one shared project.

**Status: foundation, hardened.** The Hub, projects, settings, transactions and shared data layer work. All six studios are labelled placeholders. See [docs/STATUS.md](docs/STATUS.md).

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

There is no `package-lock.json` yet, and CI will not run without one. See [docs/BUILD_AND_DEPLOY.md](docs/BUILD_AND_DEPLOY.md).

## No computer? Let GitHub build it

GitHub can create the lockfile, run every check and publish the app. The steps are in [docs/BUILD_AND_DEPLOY.md](docs/BUILD_AND_DEPLOY.md).

## Find your way around

| Folder | What is in it |
|---|---|
| `src/app` | Start-up, wiring, navigation shell |
| `src/hub` | Hub, project and settings screens |
| `src/studios/*` | One self-contained module per studio, each with a README |
| `src/shared` | Data models and services every studio uses |
| `tests` | Architecture and browser tests; unit tests sit beside the code |
| `docs` | [Architecture](docs/ARCHITECTURE.md), [data model](docs/DATA_MODEL.md), [electrical rules](docs/ELECTRICAL_RULES.md), [build and deploy](docs/BUILD_AND_DEPLOY.md), [dependencies](docs/DEPENDENCIES.md), [status and roadmap](docs/STATUS.md) |
