// Tiny early entry: paints the loading screen before the (large) map bundle has downloaded.
// index.html loads this before main.ts; mountHud() later adopts the same #lb-loader element.
import '@fontsource-variable/mona-sans/standard.css';
import './hud.css';
import { showLoader } from './loading.ts';

showLoader();
