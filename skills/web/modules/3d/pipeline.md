# 3d/pipeline — assets, budgets, posters

Add 3D only when it strengthens the product (physical goods, spaces, configurators). Otherwise a great photo or video wins.

## Budgets
- Hero model ≤ 1.5 MB after compression (≤ 3 MB for a configurator), textures ≤ 2K (1K on mobile), ≤ 100k triangles for a hero object.
- Draw calls in the low hundreds at most; 60 fps on a mid laptop, 30+ fps on a mid phone.
- 3D never delays LCP: the poster is the LCP element; the scene loads after it.

## Optimize every model
```bash
node <kit>/scripts/optimize-3d.mjs raw/hero.glb public/models/hero.glb            # hero object
node <kit>/scripts/optimize-3d.mjs raw/car.glb public/models/car.glb --configurator --keep-parts
node <kit>/scripts/optimize-3d.mjs public/models --check                            # inspect only, budgets as exit code
```
`<kit>` is the agent-kit root (full paths are in the route hint and the session's `Kit scripts:` line). The script runs pinned `@gltf-transform/cli optimize` (dedup, prune, weld, simplify, instance, Meshopt, WebP textures resized to 2048) and prints before/after: bytes, triangles, draw calls, textures with sizes, estimated VRAM and the loaders the file needs. It fails on a budget miss; logs go to `.logs/optimize-3d/`, never `public/`.
- `--configurator`: 3 MB budget. `--keep-parts`: keeps named meshes and the node tree (no join, flatten or palette) so materials and parts stay addressable.
- `--no-simplify`: skips mesh simplification (`--simplify false`) for already compact (`≤ 25k` tris) or curved hero objects where simplification facets silhouettes, rims, antennas, or embossed logos while still applying Meshopt + WebP compression.
- `--compress draco` when the loader setup already uses Draco; `--textures ktx2` for many or large textures (needs KTX-Software, `toktx`, on PATH); `--texture-size 1024` for mobile-only scenes.
- R3F: `--jsx src/widgets/hero-model/Model.tsx` runs pinned `gltfjsx` on the optimized file and fixes the component (typed, no `three-stdlib` import, Biome-formatted).
- Always compare the result with the original visually before shipping: simplify can eat thin parts and logos.

## Choosing a format and loader
- Meshopt: fast decode, good default (`MeshoptDecoder`). Draco: smallest geometry, slower decode (`DRACOLoader`, decoder files self-hosted in `public/draco/`).
- WebP textures: small files, decoded to full size in VRAM. KTX2/Basis: stays compressed on the GPU — use for many or large textures (`KTX2Loader` + transcoder in `public/basis/`).
- Product viewer with AR and no custom scene: `<model-viewer>` with a `.glb` plus `.usdz` for iOS Quick Look.

## Posters and fallbacks
- Render a poster of the first frame at the same camera: from Blender, or a Playwright screenshot of the scene (`canvas.toDataURL` after the first render), exported as AVIF/WebP in two widths.
- The poster is shown until the scene is ready and stays as the fallback for reduced motion, no WebGL, `navigator.connection.saveData`, and low-end devices (`navigator.hardwareConcurrency <= 4` plus small screen).
- Keep the poster and the first rendered frame pixel-aligned so the swap is invisible.

## Multi-angle studio plates
- On `product-showcase` pages backed by a `.glb` model, render 3–5 matching WebP studio plates (`lazy`, ~35–70 KB each) from the exact same Three.js lighting rig (e.g. stereo duo, macro speaker/grille texture, silhouette profile, top controls) so visual product storytelling continues cleanly down the entire page without extra WebGL contexts.

## Lighting and look
- Bake lighting and ambient occlusion into textures where possible; real-time shadows only for one key light.
- Environment lighting from a small HDR (≤ 1K) or `RoomEnvironment` through PMREM.
- Match DESIGN.md: background color, accent, and material finish (matte, glossy, metal) come from the design tokens.

## Files
Optimized models in `public/models/` (served as-is, long cache headers), sources (`.blend`, raw `.glb`) outside the repo or in Git LFS. Note sizes in `PROJECT.md → Decisions`.
