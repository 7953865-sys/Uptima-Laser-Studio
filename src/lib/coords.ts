// Designs are stored with y running down from the top of the work area (like
// the screen). People see coordinates the laser way: 0,0 at the lower-left
// corner, y going up. `upY` converts either way (it is its own inverse).
import { getState } from "./store";
import { workArea } from "./workArea";

/** the design's work area height (on a rotary, once round the object: lib/workArea) */
export const bedHeight = () => (getState().machine ? workArea(getState().machine).h : 0);
export const upY = (y: number) => bedHeight() - y;
/** the same for positions on the bed itself (the laser head's) */
export const bedUpY = (y: number) => (getState().machine?.bedH ?? 0) - y;
