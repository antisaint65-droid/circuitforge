# Releases

Test results belong to a commit: see the [CI runs](https://github.com/antisaint65-droid/circuitforge/actions/workflows/ci.yml).

## 0.8.0: guardrails (Phase 7)

**New**

- One engine with 50 checks of the board, the circuit, part ratings and project data, shared by the Hub, the Schematic Studio and the 3D PCB Studio. Each finding says why it matters, what to do and how far to trust it, and leads to the spot.
- Rules and limits: OSH Park and custom profiles (none until you choose one), your own rules, voltage domains, and how each check is reported. Checks against shorts, damaged data, hazardous voltage and absolute maximum ratings cannot be muted.
- Connections that only a copper area completes are reported as not confirmed.
- Checks run in the background, follow edits, and say so when they could not finish.

**Upgrading**

- Opening an older project shows it in format 7 and leaves the saved one as it was. The first change you save stores format 7, and in the same step keeps the original as a checkpoint named "Before upgrade to a newer format". No design data is changed.
- A project saved in 0.8.0 does not open in 0.7.0.
- Older projects can show new findings, because more is checked. Findings never block an edit.

**Limits**

- AC voltage is not screened at all: [AC_VOLTAGE.md](AC_VOLTAGE.md).
- The fill of copper areas, cut-outs inside a board, part heights, and copper of another net near a plated hole are not checked: [GUARDRAILS.md](GUARDRAILS.md#what-is-not-checked).
- Large projects are slow to edit: [STATUS.md](STATUS.md#performance-debt).
- Not yet tried on a real phone.
- Generic parts have no ratings, so those checks say "Can't verify".

## Earlier

| Version | What it added |
|---|---|
| 0.7.0 | Schematic Studio, KiCad projects in and out |
| 0.6.0 | 3D PCB Studio |
| 0.5.0 | Component Library |
