# 3d/runtime — fast scenes in the browser

Showcase profile: vanilla three.js in a page script (as Apple does). App profile or complex interactive scenes: React Three Fiber 9 + drei 10.

## Loading
- Start with the poster. Import the 3D code dynamically when the section is ~1 viewport away (IntersectionObserver), or after `requestIdleCallback` for a hero.
- Skip 3D entirely and keep the poster when: `prefers-reduced-motion: reduce`, no WebGL2, Save-Data, or a low-end device.
- Fade the canvas in over the poster after the first frame renders.

## Vanilla three.js
```js
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
renderer.toneMapping = THREE.NeutralToneMapping;
renderer.outputColorSpace = THREE.SRGBColorSpace;
const scene = new THREE.Scene();
scene.environment = new THREE.PMREMGenerator(renderer).fromScene(new RoomEnvironment(), 0.08).texture;
const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
const { scene: model } = await loader.loadAsync('/models/product.glb');
const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
model.traverse((obj) => {
  if (obj.isMesh && obj.material) {
    obj.material.envMapIntensity = 0.85;
    for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
      if (obj.material[key]) obj.material[key].anisotropy = maxAniso;
    }
  }
});
scene.add(model);

let needsRender = true;
const render = () => { if (needsRender) { renderer.render(scene, camera); needsRender = false; } };
renderer.setAnimationLoop(render);           // cheap: renders only when invalidated
const invalidate = () => { needsRender = true; };
```
- **Never clip 3D models in mid-air:** mount `<canvas>` full-bleed (`position: absolute; inset: 0`) across the entire section rather than inside an invisible sub-box (`h-[40svh] overflow-hidden`), so a model only ever meets real viewport/section edges or an opaque/frosted UI layer. For asymmetric split layouts, use `camera.setViewOffset(...)` instead of shrinking the canvas rectangle.
- Frame from the model's `boundingSphere` against BOTH vertical and horizontal FOV: pull the camera back proportionally when `aspect < 1.25` so antennas, handles, and wide shapes stay unclipped across portrait and narrow viewports.
- Render on demand: call `invalidate()` from scroll progress, pointer input or animation updates; idle scenes cost nothing.
- Pause the loop off-screen (`IntersectionObserver` → `renderer.setAnimationLoop(null)`) and on `visibilitychange`.
- Resize with a `ResizeObserver` on the canvas container; update `camera.aspect` and `renderer.setSize(w, h, false)`.
- Keep `antialias: true` by default. Use `THREE.NeutralToneMapping` (`outputColorSpace = THREE.SRGBColorSpace`) rather than `ACESFilmicToneMapping` on colored/dark product hardware so materials keep vivid chroma and deep blacks without milky highlights; pair dark `product-showcase` stages with a dark studio enclosure (`#020203`) lit by 4–5 narrow HDR LED strip panels through `PMREMGenerator.fromScene(studio, 0.02)` (no `AmbientLight`), and keep `RoomEnvironment` blur (`0.08`, `envMapIntensity: 0.85`) for light scenes. If using custom post-processing (`EffectComposer`), configure multisampled targets (`samples: 4`) or `SMAAPass` and mark the canvas `data-aa="post"`.
- Pre-warm glTF `KHR_materials_variants` lazily during idle (right after first paint) so scroll-driven variant swaps never drop a frame; in scroll-pinned sections, hide the fallback poster immediately (`hidden`, not a timed crossfade) inside `onReady` so a rotated scrolled frame never ghosts over the static frame-0 poster.
- Drive scroll-linked motion from GSAP ScrollTrigger progress (see `motion/scroll-story`), not from scroll events.
- Dispose on teardown: geometries, materials, textures, render targets, `renderer.dispose()`; remove listeners.

## React Three Fiber + drei
```tsx
<Canvas frameloop="demand" dpr={[1, 2]} gl={{ antialias: true, powerPreference: 'high-performance' }} camera={{ fov: 35, position: [0, 0, 6] }}>
  <PerformanceMonitor onDecline={() => setDpr(1)} />
  <Suspense fallback={null}>
    <Environment preset="studio" resolution={256} />
    <Model />
  </Suspense>
</Canvas>
```
- `frameloop="demand"` + `invalidate()` when something changes; `useFrame` only for continuous motion.
- `useGLTF('/models/x.glb')` with `useGLTF.preload`; Meshopt and Draco decoders are supported by drei's loader.
- Reuse geometries and materials; `<Instances>` / `<Merged>` for repeats; `<Detailed>` for LOD; `<Bvh>` for fast raycasting; `<AdaptiveDpr>` while moving.
- Load with `next/dynamic(() => import('./Scene'), { ssr: false, loading: () => <Poster /> })`.
- State changes that don't affect React output go through refs, not `setState`, inside the loop.

## Quality checks
- 60 fps while interacting (DevTools Performance, or `renderer.info.render.calls` and `.triangles` logged once in dev).
- GPU memory stable after navigating away and back (no leaks).
- No long tasks > 50 ms on the main thread during load; decoding happens in workers (Meshopt/Draco/Basis do).
- Inspect the **live interactive `<canvas>`** (not just the static poster) at DPR 2 (`click-audit.mjs` saves `-canvas-*.png`) on high-contrast curved silhouettes and thin geometry; reduced-motion and mobile fallbacks reviewed in screenshots.
