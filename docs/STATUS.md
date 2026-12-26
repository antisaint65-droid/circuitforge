# Status

Version 0.4.0: Phase 3, Hub integration and workspace. No studio has been built.

Test results belong to a commit, so they are not copied here. See the [CI runs](https://github.com/antisaint65-droid/circuitforge/actions/workflows/ci.yml).

## Complete

- **Hub:** create, open, search, recent projects, four templates, recent activity, links to all six studios
- **Projects:** import, backup, duplicate, delete, checkpoints, project settings, a read-only list of parts and nets
- **Revisions:** what each save changed, from which studio, and when
- **Workspace:** the same header and panel on every project page and studio
- **Settings:** learning (with studio overrides), theme, motion, rendering, performance, offline copy, units, what each studio shows first
- **Search:** projects, studios, settings, templates and built-in parts, and the parts and nets of the open project
- **Engineering core:** models, connectivity, transactions, commands, events, recovery, migrations, 23 checks. See ENGINEERING_API.md and ELECTRICAL_RULES.md.

## Placeholders

All six studios. Each says so, lists what is planned, and shows real counts from the project. None has working tools.

## Works, with limits

- **Rendering quality** controls interface animation. Nothing draws in 3D yet.
- **Battery saver** limits heavy jobs and holds background work. The app has little of either so far. Its thresholds have not been tuned on a phone.
- **Per-studio settings** cover lessons and the first view, because there is nothing else to set yet.
- **Search** does not look inside projects that are not open.
- **The revision log** cannot restore a revision; checkpoints do that. Saves made before 0.3 are not in it, and those made with 0.3 say less.
- **KiCad** files are read and recognised, not converted.
- **Undo history** is lost when the app closes.

## Not implemented

Studio tools, simulation, firmware building, manufacturing files, native builds, cloud sync, and live notice of changes in other tabs. For missing electrical checks, see ELECTRICAL_RULES.md.

## Next

Schematic Studio with a small part picker, then 3D Studio.
