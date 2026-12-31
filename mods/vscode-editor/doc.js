import { theme, settings, shared, setShared, readTextFile, writeTextFile } from "herdr";
import { EditorState } from "gpui-base";
import { docs, fileKey, focusedGroup, group, update } from "./open.js";
import { languageOf } from "./language.js";
import { formats, format, change, follow } from "./format.js";
import { EDITS, History, linesAt } from "./edits.js";

/** Marks a file as having unsaved changes, for the tab bar. */
function setDirty(key, dirty) {
  const all = shared("vscode.dirty") ?? {};
  if (Boolean(all[key]) === dirty) return;
  const next = { ...all };
  if (dirty) next[key] = true; else delete next[key];
  setShared("vscode.dirty", next);
}

/** The indent a file already uses: { size, tabs }. */
function indentOf(text) {
  const steps = {};
  let last = 0;
  for (const line of text.split("\n", 400)) {
    if (/^\t/.test(line)) return { size: 4, tabs: true };
    const n = /^ *(?=[^\s*])/.exec(line)?.[0].length;
    if (n === undefined) continue;
    if (n > last) steps[n - last] = (steps[n - last] ?? 0) + 1;
    last = n;
  }
  const best = Object.entries(steps).sort((a, b) => b[1] - a[1])[0]?.[0];
  return { size: [2, 4, 8].includes(Number(best)) ? Number(best) : 2, tabs: false };
}

/** One open file: its text, what's on disk, and its unsaved changes. */
export class Doc {
  constructor(space, file, on, cx) {
    this.space = space;
    this.file = file;
    this.on = on;
    this.key = fileKey(file, on);
    this.load(cx);
  }

  /** Editing or saving keeps a preview tab. */
  pin() { if (group(this.space).preview === this.file) update(this.space, { preview: null }); }

  /** The same file as loaded in the other group, or null. */
  twin() { return [...docs().values()].find(d => d !== this && d.key === this.key && d.code) ?? null; }

  /** Passes text still waiting on to the other copy. */
  push() {
    if (!this.pending) return;
    this.pending.cancel();
    this.pending = null;
    if (this.code) this.twin()?.mirror(this);
  }

  /** Takes the other copy's text and saved state; the cursor stays where it was. */
  mirror(from) {
    const value = from.code.value();
    this.base = from.base;
    this.crlf = from.crlf;
    this.conflict = from.conflict;
    if (this.code.value() === value) return;
    const at = this.code.selected_range();
    this.history?.reset(value);
    this.code.set_value(value);
    this.code.set_selected_range({ start: Math.min(at.start, value.length), end: Math.min(at.end, value.length) });
  }

  /** The color of what the grammar leaves without one: in a script, its variables. */
  ink(t) { return this.script && !this.plain ? t.ansi1 : t.foreground; }

  get dirty() { return Boolean(this.code && !this.readonly && this.text() !== this.base); }

  text() { const value = this.code.value(); return this.crlf ? value.replace(/\n/g, "\r\n") : value; }

  load(cx) {
    cx.spawn(async cx => {
      try {
        const disk = await readTextFile(this.file, { on: this.on });
        if (disk === null) this.error = "Este archivo ya no existe.";
        else if (disk.includes("\0")) this.error = "Archivo binario: no se puede mostrar como texto.";
        else this.start(disk, cx);
      } catch { this.error = "No se puede abrir: es binario, ocupa más de 1 MB o no se puede leer."; }
      cx.notify();
    });
  }

  start(disk, cx) {
    this.crlf = disk.includes("\r\n");
    const plain = disk.replace(/\r\n/g, "\n");
    // Mixed line endings couldn't be written back as they were.
    this.readonly = this.on !== null || (this.crlf ? plain.replace(/\n/g, "\r\n") : plain) !== disk;
    this.base = disk;
    let draft = null;
    try { draft = JSON.parse(localStorage.getItem(`draft:${this.key}`)); } catch {}
    const { language, most, script = false } = languageOf(this.file.split("/").pop(), plain);
    this.indent = indentOf(plain);
    this.language = language;
    this.script = script;
    this.plain = plain.split("\n", most + 1).length > most;
    this.code = this.build(plain);
    if (this.code.value() !== plain) { this.error = "Este archivo no se puede editar aquí sin alterar su contenido."; this.code.release(); this.code = null; return; }
    const twin = this.twin();
    if (twin) this.mirror(twin);
    else if (draft && !this.readonly && draft.text !== disk) {
      this.code.set_value(draft.text.replace(/\r\n/g, "\n"));
      this.base = draft.base;
      this.conflict = draft.base !== disk;
      this.restored = true;
      setDirty(this.key, true);
    }
    this.history = new History(this.code.value());
  }

  /**
   * An editor for a text. Coloring goes over the whole file at every key, so very long ones go without.
   * Go calls "variable" the name of a call, and gives the other names no color: those take the one `ink` gives.
   */
  build(value) {
    const t = theme(), indent = this.indent, code = EditorState.new({
      language: this.plain ? "txt" : this.language, value, readonly: this.readonly, soft_wrap: localStorage.getItem("wrap") === "1", tab_size: indent.size, hard_tabs: indent.tabs,
      font_family: settings().font_family ?? "JetBrains Mono", font_size: settings().font_size,
      syntax: { keyword: t.ansi5, string: t.ansi2, "string.escape": t.ansi3, comment: t.ansi8, function: this.script ? t.foreground : t.ansi6, type: "#f06431", number: t.ansi3, boolean: t.ansi3, constant: t.ansi3,
        variable: this.script ? t.ansi6 : ["d", "sh"].includes(this.language) ? t.ansi1 : t.foreground, operator: t.foreground, punctuation: t.foreground, heading: t.ansi6, strong: "#f06431", emphasis: t.ansi5, code: t.ansi2, quote: t.ansi3, list: t.ansi1, link: t.ansi3 },
    });
    code.on("change", (_e, cx) => { if (this.code === code) this.changed(cx); });
    code.on("focus", () => { this.hot = true; });
    code.on("blur", () => { this.hot = false; this.left = Date.now(); });
    return code;
  }

  /** Whether the keyboard is, or was a moment ago, in this file. */
  get used() { return Boolean(this.hot) || Date.now() - (this.left ?? 0) < 400; }

  /** Makes one change and leaves `select` selected. */
  apply(edit) {
    if (!edit || !this.code || this.readonly) return;
    this.code.set_selected_range({ start: edit.start, end: edit.end });
    this.code.replace(edit.text);
    this.code.set_selected_range(edit.select);
    this.code.focus();
  }

  /** Runs an edit from the menus or the keys: undo, redo, the clipboard, or one on whole lines. */
  edit(name, cx) {
    if (!this.code) return;
    const text = this.code.value(), at = this.code.selected_range(), empty = at.start === at.end, line = linesAt(text, at);
    this.note(text);
    if (name === "undo" || name === "redo") { if (!this.readonly) this.apply(this.history.step(name === "undo" ? -1 : 1)); }
    else if (name === "selectall") { this.code.focus(); this.code.set_selected_range({ start: 0, end: text.length }); }
    else if (name === "selectline") { this.code.focus(); this.code.set_selected_range({ start: line.from, end: Math.min(text.length, line.to + 1) }); }
    else if (name === "cut" || name === "copy") {
      cx.write_to_clipboard(empty ? `${text.slice(line.from, line.to)}\n` : text.slice(at.start, at.end));
      if (name === "cut") this.apply(empty ? EDITS.deleteline(text, at) : { ...at, text: "", select: { start: at.start, end: at.start } }); else this.code.focus();
    } else if (name === "paste") {
      const put = cx.read_from_clipboard()?.replace(/\r\n/g, "\n");
      if (put) this.apply({ ...at, text: put, select: { start: at.start + put.length, end: at.start + put.length } });
    } else if (EDITS[name]) this.apply(EDITS[name](text, at, this.file));
  }

  /** Keeps the undo history up to date with the text. */
  note(text) {
    const edit = this.history && change(this.history.text, text);
    if (edit) this.history.note(edit, text, Date.now());
  }

  /** Turns the colors on or off. */
  recolor() {
    if (!this.code) return;
    const old = this.code, at = old.selected_range();
    this.plain = !this.plain;
    this.code = this.build(old.value());
    this.code.set_selected_range(at);
    this.follows = false;
    this.code.focus();
    old.release();
  }

  changed(cx) {
    this.note(this.code.value());
    // Setting a long text is slow, so the other copy follows at a pause. Only the copy in use passes its text on.
    if (!this.readonly && focusedGroup(this.space.split("|")[0]) === this.space && this.twin()) {
      this.pending?.cancel();
      this.pending = cx.timer.after(400, () => this.push());
    }
    const dirty = this.text() !== this.base;
    if (dirty) { this.pin(); }
    setDirty(this.key, dirty);
    this.draftTimer?.cancel();
    this.draftTimer = cx.timer.after(500, () => this.keepDraft());
  }

  /** Unsaved text survives closing the tab or the app. */
  keepDraft() {
    if (!this.code || this.readonly || this.twin()?.pending) return;
    const text = this.text();
    if (text === this.base) localStorage.removeItem(`draft:${this.key}`);
    else localStorage.setItem(`draft:${this.key}`, JSON.stringify({ text, base: this.base }));
  }

  /** Follows edits made elsewhere, unless there are unsaved ones here. */
  async sync(cx) {
    if (this.syncing || this.saving || this.pending || this.twin()?.pending) return;
    this.syncing = true;
    try {
      const base = this.base, disk = await readTextFile(this.file, { on: this.on });
      if (!this.code || this.saving || this.base !== base) return;
      const conflict = disk !== base && this.text() !== base && this.text() !== disk;
      if (disk !== null && disk !== base && !conflict) this.replace(disk);
      if (Boolean(this.conflict) !== conflict || disk !== base) { this.conflict = conflict; cx.notify(); }
    } catch {} finally { this.syncing = false; }
  }

  replace(disk) {
    const plain = disk.replace(/\r\n/g, "\n"), at = this.code.selected_range();
    this.crlf = disk.includes("\r\n");
    this.base = disk;
    this.conflict = false;
    if (this.code.value() !== plain) {
      this.history?.reset(plain);
      this.code.set_value(plain);
      this.code.set_selected_range({ start: Math.min(at.start, plain.length), end: Math.min(at.end, plain.length) });
    }
    setDirty(this.key, false);
    this.keepDraft();
  }

  /** Saves, and then formats when that's on: a file Prettier can't read is saved all the same. */
  async save(cx, force = false) {
    if (!await this.write(cx, force)) return false;
    if (formats() && this.on === null) await this.format(cx);
    return true;
  }

  /** Runs Prettier on the saved file and saves the result, unless something was typed meanwhile. */
  async format(cx) {
    const text = this.text(), turn = this.formatting = {};
    try {
      const done = await format(this.file);
      if (this.formatting !== turn || !this.code || this.text() !== text || this.base !== text) return;
      if (done?.error) { this.problem = `Guardado, pero Prettier no ha podido darle formato: ${done.error}`; return; }
      const from = this.code.value(), edit = done && change(from, done.text.replace(/\r\n/g, "\n"));
      if (!edit) return;
      const at = this.code.selected_range();
      this.code.set_selected_range({ start: edit.start, end: edit.end });
      this.code.replace(edit.text);
      this.code.set_selected_range({ start: follow(at.start, from, edit), end: follow(at.end, from, edit) });
      await this.write(cx);
    } finally { if (this.formatting === turn) this.formatting = null; cx.notify(); }
  }

  /** Writes the file only if it's still what was opened, or `force` replaces what's there. */
  async write(cx, force = false) {
    if (!this.code || this.readonly || this.saving) return false;
    this.twin()?.push();
    this.push();
    this.saving = true;
    const text = this.text();
    try {
      const expected = force ? await readTextFile(this.file) : this.base;
      if (text !== expected) await writeTextFile(this.file, text, expected);
      this.base = text;
      this.conflict = false;
      this.problem = null;
      this.restored = false;
      const twin = this.twin();
      if (twin) { twin.base = text; twin.conflict = false; twin.problem = null; }
      setDirty(this.key, this.text() !== text);
      this.keepDraft();
      this.pin();
      return true;
    } catch (error) {
      const disk = await readTextFile(this.file).catch(() => undefined);
      if (disk !== undefined && disk !== this.base) this.conflict = true;
      else this.problem = `No se ha podido guardar: ${error}`;
      return false;
    } finally { this.saving = false; cx.notify(); }
  }

  discard() {
    this.draftTimer?.cancel();
    this.dropped = true;
    localStorage.removeItem(`draft:${this.key}`);
    setDirty(this.key, false);
  }

  /** Lets the file go; unsaved text stays as a draft unless it was discarded. */
  release() {
    this.draftTimer?.cancel();
    this.push();
    // With another copy open, the unsaved text is still there.
    if (!this.twin()) {
      if (!this.dropped) this.keepDraft();
      setDirty(this.key, false);
    }
    this.code?.release();
    this.code = null;
  }
}
