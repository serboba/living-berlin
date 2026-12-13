// Tiny early entry: paints the loading screen before the (large) map bundle has downloaded.
// index.html loads this before main.ts; mountHud() later adopts the same #lb-loader element.
import '@fontsource-variable/mona-sans/standard.css';
import './hud.css';
import { showLoader } from './loading.ts';

const loader = showLoader();
// If the app bundle dies before the HUD mounts (no WebGL, script error) or never arrives, say so
// instead of leaving a progress bar that never moves. mountHud() adds #lb-hud and takes over.
const stuck = (msg: string) => { if (!document.getElementById('lb-hud') && loader.el.isConnected) loader.set(0, msg); };
window.addEventListener('error', () => stuck('The map could not start. Your browser may not support WebGL; try reloading.'), { once: true });
setTimeout(() => stuck('Still loading. On a slow connection this can take a while; reload to try again.'), 30_000);
