import { spaces, shared, setShared } from "herdr";

/** The loaded files, by key, shared by the mods of this layout. */
export const docs = () => globalThis[Symbol.for("vscode.docs")] ??= new Map();
export const fileKey = (path, on) => `${on ?? ""}:${path}`;

const EMPTY = { files: [], active: null, preview: null, focus: 0 };

/** A space has two editor groups: the main one, named after it, and the one at its side. */
export const sideOf = (space) => `${space}|side`;
export const isSide = (id) => id.endsWith("|side");

/** The key of a group's own copy of a file: each side has its cursor and scroll. */
export const docKey = (id, path, on) => fileKey(path, on) + (isSide(id) ? "|side" : "");
export const otherSide = (id) => isSide(id) ? id.split("|")[0] : sideOf(id);

/** Hands a group's loaded copy to the other one. A copy already there is left for the editor to let go. */
function rehome(from, to, path) {
  for (const [key, doc] of [...docs()]) if (doc.space === from && doc.file === path) {
    const next = docKey(to, path, doc.on), old = docs().get(next);
    docs().delete(key);
    if (old) docs().set(`closed:${Date.now()}:${next}`, old);
    doc.space = to;
    docs().set(next, doc);
  }
}

/** A group's open files: { files, active, preview, focus }. */
export const group = (id) => ({ ...EMPTY, ...(shared("vscode.groups") ?? {})[id] });

/** Changes several groups at once: { [group]: change }. */
export function updateAll(changes) {
  const next = { ...(shared("vscode.groups") ?? {}) };
  for (const [id, change] of Object.entries(changes)) next[id] = { ...group(id), ...change };
  setShared("vscode.groups", next);
}
export const update = (id, change) => updateAll({ [id]: change });

/** The group used last in a space: where files open. */
export function focusedGroup(space) {
  const side = sideOf(space);
  return shared("vscode.side")?.[space] && group(side).files.length ? side : space;
}
export function focusGroup(id) {
  const space = id.split("|")[0], on = isSide(id);
  if (Boolean(shared("vscode.side")?.[space]) !== on) setShared("vscode.side", { ...(shared("vscode.side") ?? {}), [space]: on });
}

/** The shown space's current file as loaded by the editor, or null. */
export function activeDoc() {
  const space = spaces().find(s => s.active), id = space && focusedGroup(space.id), path = id && group(id).active;
  return path ? docs().get(docKey(id, path, space.machine)) ?? null : null;
}

/** A group without a file: its neighbour shows instead. */
function without(now, path) {
  const at = now.files.indexOf(path), files = now.files.filter(f => f !== path);
  return { files, active: now.active === path ? files[Math.min(at, files.length - 1)] ?? null : now.active, preview: now.preview === path ? null : now.preview };
}

/**
 * Shows a file in the editor of the shown space.
 * @param path Absolute path of the file, or a comparison from compare().
 * @param keep False opens it as the preview tab, which the next one replaces. True also moves the keyboard to it.
 * @param line Line to put the cursor on, from 1.
 * @param match Part of that line to select: { at, length }.
 */
export function openFile(path, keep, line, match) {
  const space = spaces().find(s => s.active);
  if (!space) return;
  const used = focusedGroup(space.id), id = [used, otherSide(used)].find(g => group(g).files.includes(path)) ?? used;
  if (line) (globalThis[Symbol.for("vscode.goto")] ??= new Map()).set(docKey(id, path, space.machine), { line, match });
  const now = group(id), focus = keep ? Date.now() : now.focus;
  focusGroup(id);
  if (now.files.includes(path)) return update(id, { active: path, focus, preview: keep && now.preview === path ? null : now.preview });
  const files = [...now.files], at = files.indexOf(now.preview);
  if (at >= 0) files.splice(at, 1, path);
  else files.splice(files.indexOf(now.active) + 1 || files.length, 0, path);
  update(id, { files, active: path, focus, preview: keep ? null : path });
}

/** Puts a file in a group, taking it from the other one with its unsaved text. */
export function moveTo(id, path, index) {
  const from = otherSide(id), now = group(id), other = group(from);
  const files = now.files.filter(f => f !== path);
  files.splice(index ?? files.length, 0, path);
  if (!now.files.includes(path)) rehome(from, id, path);
  updateAll({ [id]: { files, active: path, focus: Date.now(), preview: now.preview === path ? null : now.preview }, ...(other.files.includes(path) ? { [from]: without(other, path) } : {}) });
  focusGroup(id);
}

/** Remembers closed tabs, to open them again. */
export function remember(id, paths) {
  const space = id.split("|")[0], all = shared("vscode.closed") ?? {};
  if (paths.length) setShared("vscode.closed", { ...all, [space]: [...(all[space] ?? []).filter(p => !paths.includes(p)), ...paths].slice(-30) });
}

/** Opens a file in another group too, the one at the side by default, leaving it where it was. */
export function openAside(path, to) {
  const space = spaces().find(s => s.active);
  if (!space) return;
  const id = to ?? sideOf(space.id), now = group(id);
  update(id, { files: now.files.includes(path) ? now.files : [...now.files, path], active: path, focus: Date.now(), preview: now.preview === path ? null : now.preview });
  focusGroup(id);
}

/** Closes a file's tab and shows its neighbour. */
export function closeFile(id, path) {
  const now = group(id);
  if (!now.files.includes(path)) return;
  remember(id, [path]);
  const left = without(now, path), space = id.split("|")[0], side = group(sideOf(space));
  if (isSide(id) || left.files.length || !side.files.length) return update(id, left);
  for (const f of side.files) rehome(sideOf(space), space, f);
  updateAll({ [space]: side, [sideOf(space)]: EMPTY });
}

/** Follows a renamed or moved file or folder in the open tabs. */
export function renamed(from, to) {
  const swap = f => f === from ? to : f?.startsWith(`${from}/`) ? to + f.slice(from.length) : f, changes = {};
  for (const id of Object.keys(shared("vscode.groups") ?? {})) {
    const now = group(id);
    if (now.files.some(f => swap(f) !== f)) changes[id] = { files: now.files.map(swap), active: swap(now.active), preview: swap(now.preview) };
  }
  if (Object.keys(changes).length) updateAll(changes);
}

/** The path a comparison opens under: two files, or a file in one commit ("HEAD": what isn't committed). */
export const compare = (left, right) => `diff:///${encodeURIComponent(left)}///${encodeURIComponent(right)}`;
export const inCommit = (hash, path) => `commit:///${hash}///${encodeURIComponent(path)}`;

/** What an opened path is: { kind: "file" | "diff" | "commit", file, left?, hash?, name, tip }. */
export function describe(path) {
  const base = p => p.split("/").pop(), [kind, a, b] = path.split(":///").flatMap((x, i) => i ? x.split("///") : [x]);
  if (kind === "diff" && b) { const left = decodeURIComponent(a), file = decodeURIComponent(b); return { kind, left, file, name: `${base(left)} ↔ ${base(file)}`, tip: `${left} ↔ ${file}` }; }
  if (kind === "commit" && b) { const file = decodeURIComponent(b); return { kind, hash: a, file, name: `${base(file)} (${a === "HEAD" ? "sin confirmar" : a})`, tip: `${file} · ${a}` }; }
  return { kind: "file", file: path, name: base(path), tip: path };
}
