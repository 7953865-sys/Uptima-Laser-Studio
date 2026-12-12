// Nested groups. An object's `groupId` is its outermost group (what a click selects); `innerGroups`
// lists the groups it was in before that, the most recent last. Group pushes, Ungroup pops one level.
import type { Item } from "./types";
import { newId } from "./store";

/** The objects a selection holds: one per outer group (all its members), one per loose item. A group is one
 *  object to Align, Distribute and Group (the user, 2026-12-11): nothing inside it moves on its own. */
export function objectsOf<T extends Item>(items: T[]): T[][] {
  const out = new Map<string, T[]>();
  for (const it of items) {
    const k = it.groupId ?? `#${it.id}`;
    out.set(k, [...(out.get(k) ?? []), it]);
  }
  return [...out.values()];
}

/** Put an object into a new outer group, keeping the group it was in underneath. */
export function pushGroup<T extends Item>(it: T, gid: string): T {
  const c = { ...it, groupId: gid } as T;
  if (it.groupId) c.innerGroups = [...(it.innerGroups ?? []), it.groupId];
  return c;
}

/** Take an object out of its outer group only: the group it was in before comes back. */
export function popGroup<T extends Item>(it: T): T {
  const { groupId: _g, innerGroups, ...rest } = it;
  const stack = [...(innerGroups ?? [])];
  const back = stack.pop();
  return { ...rest, ...(back ? { groupId: back } : {}), ...(stack.length ? { innerGroups: stack } : {}) } as T;
}

/** Take an object out of every group. */
export function noGroups<T extends Item>(it: T): T {
  const { groupId: _g, innerGroups: _i, ...rest } = it;
  return rest as T;
}

/** Groups that arrays and nesting make themselves (their Group checkbox) have ids starting with this. Nesting opens
 *  them, so an array's copies, or parts nested before, nest one by one; a group the user made nests as one piece. */
const AUTO_GROUP = "auto";
export const autoGroupId = () => newId(AUTO_GROUP);
export function openAutoGroup<T extends Item>(it: T): T {
  while (it.groupId?.startsWith(AUTO_GROUP)) it = popGroup(it);
  return it;
}

/** Copies get their own group ids at every level, so they never join the originals' groups. */
export function freshGroups<T extends Item>(items: T[]): T[] {
  const remap = new Map<string, string>();
  const re = (g: string) => { if (!remap.has(g)) remap.set(g, g.startsWith(AUTO_GROUP) ? autoGroupId() : newId("g")); return remap.get(g)!; };
  return items.map((it) => {
    const c = { ...it };
    if (it.groupId) c.groupId = re(it.groupId);
    if (it.innerGroups?.length) c.innerGroups = it.innerGroups.map(re);
    return c;
  });
}
