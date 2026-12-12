# Bistro · Meep

Amazon Lumberyard's *Bistro* (exterior, at night) in the Meep engine: the whole scene as one **MTF** package with
block-compressed textures, its **129 local lights** (string bulbs, lanterns, flood and shop-window spots, the
terrace pendants, the Vespa's headlight) each with a **shadow drawn once and kept**, at a **fixed resolution chosen
per light** so that shadow texels are about the same width wherever they land, under the engine's **GPU sky** at
blue hour.

Vite + TypeScript, WebGPU only (a current Chrome or Edge).

## Content

The baked content (`public/content/`: the package, its texture files, the manifest and the lightmap, 2 GB) is
committed, so the demo runs and deploys without the source; `npm run bake` remakes it from the source glTF, which
lives outside the repository.

**Source**: the Bistro exterior glTF with its lights, `Bistro_v5_2/exterior/v7/scene.gltf` (set `BISTRO_SRC` if
yours is elsewhere). It is the original *BistroExterior* only: the bistro's interior (the *BistroInterior* scene,
which `Bistro_v5_2/gltf-v1` merges in) is not part of it, and the bistro behind its windows is an empty shell, as in
the original exterior. Its 129 point and spot lights carry their source radius and their shadow near clip
(`extras.radius`, `extras.near_clip_distance`); the bake takes them as they are. Its directional light (a 0.03 lx
moon) is left out: the sky brings its own.

## Pipeline

```
scene.gltf ──tools/bake──▶ public/content ──▶ the app
```

**Bake**: `npm run bake` (or one stage: `npm run bake -- mtf`, `npm run bake -- manifest`, `npm run bake -- lightmap`). A stage skips its work
when its output is newer than its inputs; `BISTRO_FORCE=1` redoes it.

- **mtf** → `content/scene.mtf` + `content/textures/`: the scene converted by
  [`@woosh/gltf2mtf`](https://www.npmjs.com/package/@woosh/gltf2mtf) with its defaults: optimized (parts that repeat
  are stored once), every texture as BC7/BC5 and ASTC 4×4 block files with their mips beside an AVIF fallback.
  A device fetches one block file a texture: its coarse levels at load, finer levels by range request as they are
  sampled. The scene's 274 textures make 395 block files and 199 AVIFs (2 GB in all, 11 minutes on a 32-core
  machine); 19 textures (1×1 and other sizes that are not whole 4×4 blocks) have no block files and load from their
  AVIF. MTF holds no lights; the next stage writes them.
- **manifest** → `content/manifest.json`: the lights, converted exactly as the engine's own
  glTF loader converts `KHR_lights_punctual` (colour and intensity as given; a spot's angle is its outer cone and its
  penumbra 1 − inner/outer; radius and near clip from the extras, the near clip falling back to the radius), at their
  nodes' world poses; the sky's sun; and two views (*Terrace*, the source project's camera for this scene, and
  *Lane*, through the archway down the lane under the string lights).

### Sky

No environment map: the scene's environment is the engine's GPU sky (Hillaire's physical atmosphere, the Earth's as
the engine has it), which draws the background and bakes the sky light the scene is lit by indirectly, from the one
directional light. That light is set for **blue hour**: the sun **4° under the horizon**, at azimuth −52° (down the
lane, so the afterglow shows through the Lane view's archway), **8 lx** above the atmosphere, in the source moon's
cool tint. Under the horizon the renderer's transmittance is zero, so the sun lights the street only through the sky,
and it casts no shadow (none is asked for). The lamps stay the main light: chosen by eye against the two views,
since auto exposure has no floor to hold a dark scene down (at 5 lx unlit corners go black, at 15 lx the street
reads as an overcast day; a moon high in the sky only makes a dim daytime sky). `?sun=elevation,azimuth,lux` tries
another (degrees, degrees, lux).

### Lightmap

Indirect light is a baked **Brick4** volumetric lightmap (`content/lightmap.svlm`), not the real-time screen probes:
a tree of 4×4×4 probe bricks over the scene, finer near geometry down to **0.5 m** cells, within a **16 MB** budget
(433,774 probes, 15.3 MB, SH lighting per probe). The engine bakes it by path tracing on the GPU, so
`npm run bake -- lightmap` serves the app with Vite and runs it in a headless Chrome at `?bake=lightmap`
(`src/bakeLightmap.ts`): the scene loads as the app loads it (package, sky, the 129 local lights), then each probe
traces **8192 paths of up to 5 bounces** against the full scene, lit by the local lights and the sky. That took
26 minutes here. The engine's own probe bake fixes 32768 paths and 7 bounces, so `src/brick4BakeProbes.ts` is a copy
of it with the two as arguments. `BISTRO_LM_MB`, `BISTRO_LM_CELL`, `BISTRO_LM_SAMPLES` and `BISTRO_LM_BOUNCES` change
them. The app uploads the map to the scene and renders with `ShadeIndirectLightingMode.Brick4`; with no map (or
Global Illumination off) it falls back to the sky's IBL.

### Shadow resolution per light

Every local light's shadow is **pinned** (`shadow_resolution_pinned`, a patch of the atlas of a fixed side) and **not
refreshed automatically** (`shadow_refresh_automatic = false`: the scene is static, so each shadow is drawn once,
after the geometry is placed, and kept). The side is chosen so that one shadow texel covers about the same width on
what each light lights:

- **d**, the light's receiver distance: 4096 rays from the light over its cone (spot) or sphere (point), starting
  0.5 m out or at its near clip if further (its own bulb, glass and housing are not what it lights), within its
  range, against all 2.8 M triangles of the scene; the median distance at which they first meet something.
- **side = k · d / τ**: k is the width of the light's projection at unit distance, in texel-side units: a spot's
  square patch spans 2·tan(angle), a point light's octahedral patch spreads the whole sphere over side² texels, so a
  side spans √(4π). τ is the texel width every light gets: the smallest for which all the patches together fill half
  of an 8192² atlas (the slack is for packing). Sides are rounded to 32 and kept within 64…2048.

With the scene as it is, τ comes out at about **3.3 cm**: patches from 64² (shop-window spots a metre or two from the
glass) to 1120² (a lantern lighting a wide square), 33.5 M texels in all. `npm run bake -- manifest` prints the
table by kind of light. At run time every patch is placed at its side (nothing is shrunk); the atlas grows to 8192²
(a 256 MB depth texture), half full.

**Run**: `npm run dev` → http://127.0.0.1:5192. A loading bar covers the page until the package (with every
texture's coarse levels) and the lightmap are in and the scene is placed. `?view=N` starts at a view,
`?cam=x,y,z,yaw,pitch` at a spot (what `?stats` shows in the status line), `?gi=0` with Global Illumination off
(the toggle at the top left: the baked Brick4 lightmap when on, the sky's IBL only when off). Drag to look, WASD/QE to
fly, Shift faster, wheel for speed.

**Deploy**: `./tools/deploy/deploy.ps1` publishes to https://server2.company-named.com/demos/2026/12/bistro/ (see
`tools/deploy/README.md`).

`npm run shot -- --out build/shots/x.png` screenshots it in a headless Chrome with WebGPU (for checking from a
terminal).

## What is where

- `src/boot.ts` the engine and its systems · `src/bakeLightmap.ts` the lightmap bake, in the page · `src/model.ts` the MTF package, placed as a prefab · `src/sky.ts` the GPU sky
  and its sun · `src/lights.ts` the shadowed local lights · `src/manifest.ts` what the bake writes · `src/flyCamera.ts` ·
  `src/loading.ts`.
- `tools/bake/` the bake: `mtf.ts`, `lights.ts` (the manifest, with the sky's settings), `lightmap.ts`, `gltf.ts` (reading
  the source), `raycast.ts` (the triangle BVH the receiver distances are measured with).
