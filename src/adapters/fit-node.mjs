// Node binding of the fit adapter: the generated bundle is the single fit code path (CLI, function, browser).
import * as lib from '../vendor/fitchecker.bundle.mjs';
import { makeScoreFit } from '../core/fit.mjs';

export { lib };
export const scoreFit = makeScoreFit(lib);
