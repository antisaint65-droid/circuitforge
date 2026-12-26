# Build and deploy

## First run on GitHub, from a phone

1. Create a repository and add these files to its `main` branch. A push from Claude or another tool works; the `.github` folder must be included.
2. **Settings → Pages → Source:** choose **GitHub Actions**.
3. **Actions → Create lockfile → Run workflow.** It resolves the real packages, proves they install, commits `package-lock.json` and starts CI.
4. When CI is green, the `deploy` job shows the address, such as `https://<name>.github.io/<repository>/`.
5. On Android, open it in Chrome and choose **Add to Home screen**.

The first push starts CI before a lockfile exists, so that run fails on "Require a lockfile". That is expected; step 3 fixes it. If step 3 cannot push, allow it under **Settings → Actions → General → Workflow permissions → Read and write**.

GitHub Pages on a free account needs a public repository.

## What CI does

`npm ci` → type-check → unit tests → architecture tests → build → verify the output → browser tests → deploy (from `main` only). Any failure stops the rest. Nothing uses `continue-on-error`, and a browser test that passes only on a retry fails the run.

`scripts/verify-dist.mjs` fails the build if a file is missing, an address is not relative, the offline list is incomplete, the 3D renderer is anywhere but in its own file, or a worker was not built, or the start of the app holds the KiCad code.

## Testing before it goes live

Push a branch, then **Actions → CI → Run workflow** and choose it. Every check runs with the real tools and nothing is deployed. A run started this way also compares the KiCad import and export with the real KiCad 7, 8, 9 and 10; see [KICAD.md](KICAD.md). Deployment happens only from `main`.

## Base path

Pages serves the app under `/<repository>/`. Vite's `base: './'` makes every address relative, so any repository name works. Browser tests run under `/circuitforge/`, with nothing at the root, to prove it.

## Requirements

- Node 22.12 or newer
- React stays at 19.2.x until React Three Fiber supports later versions
- After changing `package.json`, run **Create lockfile** again

## If installation fails

Read the first `npm error` line. `ERESOLVE` means two packages want different versions: fix the version in `package.json`. Do not use `--force` or `--legacy-peer-deps`, which hide the conflict.
