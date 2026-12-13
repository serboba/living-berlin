Plug-in layers. Each `web/src/layers/feeds/<name>.ts` default-exports a factory `() => LayerController` (see
`web/src/core/types.ts`). `web/src/main.ts` picks them up automatically with `import.meta.glob`, after the core layers,
in file-name order. Files starting with `_` are helpers and are not loaded. Server data for them comes from
`server/src/feeds/<name>.ts` connectors served at `/api/feeds/<connector id>`.
