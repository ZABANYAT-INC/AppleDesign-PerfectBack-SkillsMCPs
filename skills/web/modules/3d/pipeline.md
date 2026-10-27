# 3d/pipeline — assets, budgets, posters

Add 3D only when it strengthens the product (physical goods, spaces, configurators). Otherwise a great photo or video wins.

## Budgets
- Hero model ≤ 1.5 MB after compression (≤ 3 MB for a configurator), textures ≤ 2K (1K on mobile), ≤ 100k triangles for a hero object.
- Draw calls in the low hundreds at most; 60 fps on a mid laptop, 30+ fps on a mid phone.
- 3D never delays LCP: the poster is the LCP element; the scene loads after it.

## Optimize every model
```bash
npx @gltf-transform/cli inspect in.glb                       # size, meshes, textures, draw calls
npx @gltf-transform/cli optimize in.glb out.glb --compress meshopt --texture-compress webp --texture-size 2048
# Draco instead of Meshopt when the loader setup already uses Draco:
npx @gltf-transform/cli optimize in.glb out.glb --compress draco --texture-compress webp
# KTX2 textures (GPU-compressed, lower VRAM) — needs KTX-Software installed:
npx @gltf-transform/cli uastc in.glb out.glb   # or etc1s for smaller, lower-quality textures
```
`optimize` runs dedup, prune, weld, simplify, instance, resize and compression in one pass; individual commands exist when you need control. Check the result visually against the original before shipping.

For R3F projects, turn the model into a typed component:
```bash
npx gltfjsx out.glb --transform --types --output src/widgets/hero-model/Model.tsx
```
`--transform` also compresses and usually cuts size by 70–90%.

## Choosing a format and loader
- Meshopt: fast decode, good default (`MeshoptDecoder`). Draco: smallest geometry, slower decode (`DRACOLoader`, decoder files self-hosted in `public/draco/`).
- WebP textures: small files, decoded to full size in VRAM. KTX2/Basis: stays compressed on the GPU — use for many or large textures (`KTX2Loader` + transcoder in `public/basis/`).
- Product viewer with AR and no custom scene: `<model-viewer>` with a `.glb` plus `.usdz` for iOS Quick Look.

## Posters and fallbacks
- Render a poster of the first frame at the same camera: from Blender, or a Playwright screenshot of the scene (`canvas.toDataURL` after the first render), exported as AVIF/WebP in two widths.
- The poster is shown until the scene is ready and stays as the fallback for reduced motion, no WebGL, `navigator.connection.saveData`, and low-end devices (`navigator.hardwareConcurrency <= 4` plus small screen).
- Keep the poster and the first rendered frame pixel-aligned so the swap is invisible.

## Lighting and look
- Bake lighting and ambient occlusion into textures where possible; real-time shadows only for one key light.
- Environment lighting from a small HDR (≤ 1K) or `RoomEnvironment` through PMREM.
- Match DESIGN.md: background color, accent, and material finish (matte, glossy, metal) come from the design tokens.

## Files
Optimized models in `public/models/` (served as-is, long cache headers), sources (`.blend`, raw `.glb`) outside the repo or in Git LFS. Note sizes in `PROJECT.md → Decisions`.
