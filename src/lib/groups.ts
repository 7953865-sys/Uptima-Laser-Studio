// Nested groups. An object's `groupId` is its outermost group (what a click selects); `innerGroups`
// lists the groups it was in before that, the most recent last. Group pushes, Ungroup pops one level.
import type { Item } from "./types";
import { newId } from "./store";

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

/** Copies get their own group ids at every level, so they never join the originals' groups. */
export function freshGroups<T extends Item>(items: T[]): T[] {
  const remap = new Map<string, string>();
  const re = (g: string) => { if (!remap.has(g)) remap.set(g, newId("g")); return remap.get(g)!; };
  return items.map((it) => {
    const c = { ...it };
    if (it.groupId) c.groupId = re(it.groupId);
    if (it.innerGroups?.length) c.innerGroups = it.innerGroups.map(re);
    return c;
  });
}
