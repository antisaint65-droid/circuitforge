# CircuitForge Component Library

Find parts, or make your own, with symbol, footprint and 3D model together.

**Status:** working. The engine and its rules are in `docs/COMPONENT_LIBRARY.md`.

| | Project data |
|---|---|
| Edits | `definitions`, `shapes` |
| Reads | `definitions`, `components`, `connectivity`, `shapes` |

## Files

- `index.ts` exports `manifest`, the only file the app may import. `editsLibrary` is what gives this studio `api.libraryEditor`.
- `Studio.tsx` picks a page from the address: the list, `part-…`, `edit-…`, `import`, `compare`, `shapes`, `categories`.
- `Editor.tsx` and the `…Tab.tsx` files edit a draft. Every change is saved at once.
- `drawings.tsx` draws symbols and footprints; `ModelView.tsx` is the 3D check view.
- `state.ts` holds the search, filters and chosen parts while the app is open.

Rules about parts belong in `shared/library/`, never here.
