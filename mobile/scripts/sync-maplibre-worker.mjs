// Copies MapLibre's web worker and Comfortaa TTF fonts into public/ so Expo serves them as static files.
// Metro does not emit the worker that maplibre-gl loads via `new URL(..., import.meta.url)`,
// so the web map points MapLibre at this copy with setWorkerUrl(). Copying Comfortaa TTFs lets
// MapLibre GL JS render map labels and passenger pills with the app's own font via `font-faces`.
// Runs on every install, keeping assets in sync with installed packages.
import { copyFileSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), '..');

const workerSource = join(dirname(require.resolve('maplibre-gl/package.json')), 'dist', 'maplibre-gl-worker.mjs');
const workerTarget = join(root, 'public', 'maplibre-gl-worker.mjs');
mkdirSync(dirname(workerTarget), { recursive: true });
copyFileSync(workerSource, workerTarget);
console.log(`maplibre worker synced to public/maplibre-gl-worker.mjs`);

const comfortaaRoot = dirname(require.resolve('@expo-google-fonts/comfortaa/package.json'));
const fontsDir = join(root, 'public', 'map-fonts');
mkdirSync(fontsDir, { recursive: true });

for (const [subpath, filename] of [
  ['400Regular/Comfortaa_400Regular.ttf', 'Comfortaa_400Regular.ttf'],
  ['700Bold/Comfortaa_700Bold.ttf', 'Comfortaa_700Bold.ttf'],
]) {
  copyFileSync(join(comfortaaRoot, subpath), join(fontsDir, filename));
}
console.log(`comfortaa map fonts synced to public/map-fonts/`);
