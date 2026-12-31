import { docKey, docs, focusGroup, focusedGroup, group, openFile } from "./open.js";

const MOST = 50, FAR = 10;

/** Where the cursor is in a loaded file: { line, column }, the line from 1. */
function cursorOf(doc, at) {
  const before = doc.code.value().slice(0, at);
  return { line: before.split("\n").length, column: at - before.lastIndexOf("\n") - 1 };
}

/** The places visited in each space, to go back to them. A new one is another file, or a jump of several lines in the same one. */
export class Trail {
  constructor() { this.spaces = new Map(); }

  of(space) {
    if (!this.spaces.has(space.id)) this.spaces.set(space.id, { list: [], at: -1 });
    return this.spaces.get(space.id);
  }

  /**
   * Notes where the cursor is now. Called a few times a second, and just before moving.
   * A new place counts once the cursor has stayed there, as a file opens at its start and moves to its line later.
   * @param sure Notes it right away.
   */
  note(space, sure = false) {
    const id = space && focusedGroup(space.id), path = id && group(id).active;
    if (!path) return;
    const trail = this.of(space), doc = docs().get(docKey(id, path, space.machine)), offset = doc?.code?.selected_range().start, now = trail.list[trail.at];
    if (trail.going) {
      if (Date.now() < trail.going.until && !(path === trail.going.path && (offset === undefined ? doc?.view : cursorOf(doc, offset).line === trail.going.line))) return;
      trail.going = null;
    }
    // A file being loaded has no cursor yet.
    if (doc && !doc.code && !doc.view && !doc.error || !doc) return;
    if (now?.path === path && now.id === id && now.offset === offset) return;
    const seen = `${id}\n${path}\n${offset}`, stayed = trail.seen === seen;
    trail.seen = seen;
    if (!sure && !stayed) return;
    const place = { id, path, offset, ...(offset === undefined ? {} : cursorOf(doc, offset)) };
    if (now?.path === path && now.id === id && Math.abs((now.line ?? 0) - (place.line ?? 0)) < FAR) { trail.list[trail.at] = place; return; }
    trail.list = [...trail.list.slice(0, trail.at + 1), place].slice(-MOST);
    trail.at = trail.list.length - 1;
  }

  /** Whether there's a place to go to, back (-1) or forward (1). */
  can(space, by) { const trail = space && this.of(space); return Boolean(trail?.list[trail.at + by]); }

  /** Goes to the previous or next place, opening its file again if it was closed. */
  go(space, by) {
    this.note(space, true);
    if (!this.can(space, by)) return;
    const trail = this.of(space), { id, path, line, column } = trail.list[trail.at += by];
    trail.going = { path, line, until: Date.now() + 3000 };
    if (group(id).files.includes(path)) focusGroup(id);
    openFile(path, true, line, line && { at: column, length: 0 });
  }
}
