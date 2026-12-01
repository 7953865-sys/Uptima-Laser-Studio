// Designs are stored with y running down from the top of the work area (like
// the screen). People see coordinates the laser way: 0,0 at the lower-left
// corner, y going up. `upY` converts either way (it is its own inverse).
import { getState } from "./store";

export const bedHeight = () => getState().machine?.bedH ?? 0;
export const upY = (y: number) => bedHeight() - y;
