import { run, setShared, shared, spaces } from "herdr";

const KEY = "vscode.hidden";

/** The spaces left out of the list, by id. They stay open, with their terminals and agents. */
export const hidden = () => new Set(shared(KEY) ?? []);

/** Leaves a space out of the list. If it's the one in use, the closest one still listed takes its place. */
export function hide(id) {
  const out = hidden().add(id), all = spaces(), at = all.findIndex(s => s.id === id);
  setShared(KEY, [...out]);
  if (!all[at]?.active) return;
  const next = all.slice(at + 1).find(s => !out.has(s.id)) ?? all.slice(0, at).findLast(s => !out.has(s.id));
  if (next) run("space.select", { id: next.id });
}

/** Puts a space back in its place in the list. */
export function show(id) { setShared(KEY, [...hidden()].filter(x => x !== id)); }
export function showAll() { setShared(KEY, []); }

/** Forgets the spaces that no longer exist. */
export function prune(ids) {
  const out = [...hidden()], left = out.filter(id => ids.has(id));
  if (left.length < out.length) setShared(KEY, left);
}

/** Goes to the next or previous listed space, or to the one listed in a position, from 1. */
export function go(where) {
  const out = hidden(), all = spaces(), listed = all.filter(s => !out.has(s.id)), at = all.findIndex(s => s.active);
  let to;
  if (where === "next") to = all.slice(at + 1).find(s => !out.has(s.id)) ?? listed[0];
  else if (where === "previous") to = all.slice(0, Math.max(0, at)).findLast(s => !out.has(s.id)) ?? listed.at(-1);
  else to = listed[Number(where) - 1];
  if (to && !to.active) run("space.select", { id: to.id });
}
