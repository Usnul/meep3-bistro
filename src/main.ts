import { bootEngine } from './boot.ts';
import { ShadeIndirectLightingMode } from '@woosh/meep-engine/src/shade/renderer/ShadeIndirectLightingMode.js';
import { FlyCamera } from './flyCamera.ts';
import { LoadingScreen } from './loading.ts';
import { loadManifest } from './manifest.ts';
import { loadModel, placeModel, sceneContext } from './model.ts';
import { addLocalLights } from './lights.ts';
import { Sky } from './sky.ts';

const CONTENT = './content/';
const status = document.getElementById('status')!;
const say = (text: string) => { status.textContent = text; };
// The bar's shares: roughly what each step takes on a fresh load.
const loading = new LoadingScreen({ engine: 5, manifest: 2, model: 85, lightmap: 3, place: 5 });

async function main(): Promise<void> {
  loading.set('engine', 0, 'Starting the engine…');
  const { engine, scene } = await bootEngine();
  loading.set('engine', 1);
  const renderer = engine.graphics!.renderer;

  // Picture: TAA, SSAO, bloom, auto exposure; virtual shadow maps for the directional light.
  renderer.feature_taa_enabled = true;
  renderer.feature_ssao_enabled = true;
  renderer.feature_bloom_enabled = true;
  renderer.feature_automatic_exposure_enabled = true;
  renderer.feature_virtual_shadow_maps = true;
  const params = new URLSearchParams(location.search);
  // Bounce light: the baked Brick4 lightmap (content/lightmap.svlm, tools/bake/lightmap.ts); off, the sky's IBL only.
  // ?bake=lightmap is the bake itself (src/bakeLightmap.ts): it lights nothing with a lightmap.
  const baking = params.get('bake') === 'lightmap';
  let lightmap = false;
  const giToggle = document.getElementById('gi') as HTMLInputElement;
  const setGI = () => {
    renderer.indirect_lighting_mode = giToggle.checked && lightmap ? ShadeIndirectLightingMode.Brick4 : ShadeIndirectLightingMode.IBL;
  };
  giToggle.checked = params.get('gi') !== '0' && !baking;
  setGI();
  giToggle.addEventListener('change', setGI);

  loading.set('manifest', 0, 'Loading the scene description…');
  const manifest = await loadManifest(CONTENT);
  loading.set('manifest', 1);

  const camera = new FlyCamera(engine, engine.viewStack.el as HTMLElement);
  const start = manifest.views[Number(params.get('view') ?? 0)] ?? manifest.views[0];
  if (start) camera.set(start);
  // ?cam=x,y,z,yaw,pitch (metres, degrees: what ?stats shows) starts at that spot instead.
  const cam = params.get('cam')?.split(',').map(Number);
  if (start && cam?.length === 5 && cam.every(Number.isFinite)) {
    const [x, y, z, yaw, pitch] = cam as [number, number, number, number, number];
    camera.set({ ...start, name: 'url', position: [x, y, z], yaw: yaw * Math.PI / 180, pitch: pitch * Math.PI / 180 });
  }
  engine.ticker.onTick.add((dt: number) => camera.update(dt));

  // The GPU sky is the only environment: no environment map is ever set. ?sun=elevation,azimuth,lux tries another
  // light (degrees, degrees, lux) over the manifest's.
  const sun = params.get('sun')?.split(',').map(Number);
  const sky = manifest.sky;
  if (sun?.length === 3 && sun.every(Number.isFinite)) Object.assign(sky.sun, { elevation: sun[0], azimuth: sun[1], illuminance: sun[2] });
  new Sky(engine, scene, sky);

  loading.set('model', 0, 'Loading the scene…');
  loading.set('lightmap', 0);
  const [bundle, context, svlm] = await Promise.all([
    loadModel(engine, `${CONTENT}${manifest.package}`, manifest.textures ?? 0, (f, text) => loading.set('model', f, text || undefined)),
    sceneContext(engine, scene),
    baking ? null : fetch(`${CONTENT}lightmap.svlm`).then(r => (r.ok ? r.arrayBuffer() : null), () => null),
  ]);
  if (svlm) {
    context.volumetric_light_map.upload(svlm);
    lightmap = true;
    setGI();
  } else if (!baking) {
    console.warn('no content/lightmap.svlm (npm run bake -- lightmap): indirect light is the sky\'s only');
  }
  loading.set('lightmap', 1);

  loading.set('place', 0, 'Placing the scene…');
  const drawn = placeModel(engine, scene, context, bundle);
  // after the geometry: their shadows are drawn once, from what is there
  const lights = addLocalLights(scene, manifest.lights);
  loading.set('place', 1);

  engine.renderingEnabled = true;
  loading.done();

  say('');
  if (params.has('stats')) {
    setInterval(() => {
      const v = camera.view();
      say(`${drawn.toLocaleString()} primitives · ${lights.length} shadowed lights
${v.position.map(c => c.toFixed(1)).join(', ')}  yaw ${(v.yaw * 180 / Math.PI).toFixed(0)}° pitch ${(v.pitch * 180 / Math.PI).toFixed(0)}°`);
    }, 250);
  }
  (window as unknown as { bistro: unknown }).bistro = { engine, scene, camera, manifest, lights };
  if (baking) await (await import('./bakeLightmap.ts')).bakeLightmap(engine, scene, params);
}

main().catch(error => {
  console.error(error);
  const text = `Failed: ${error instanceof Error ? error.message : String(error)}`;
  loading.fail(text);
  say(text);
});
