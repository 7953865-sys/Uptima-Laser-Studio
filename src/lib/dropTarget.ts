// Files dropped on the window go into the design, unless an open dialog wants them (the galvo
// calibration's photo). App.tsx asks here first.
let taker: ((paths: string[]) => void) | null = null;

export const dropTaker = () => taker;

/** Take dropped files while `fn` is set; returns the undo. */
export function takeDrops(fn: (paths: string[]) => void): () => void {
  taker = fn;
  return () => {
    if (taker === fn) taker = null;
  };
}
