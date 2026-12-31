import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Editor, Input, InputState, ScrollHandle } from "gpui-base";
import { spaces, panes, props, run, theme, settings, shared, readTextFile, writeTextFile, nextCommand, closeOverlay, openOverlay, checking, home, exec, setShared, notify } from "herdr";
import { docs, fileKey, docKey, otherSide, group, update, closeFile, sideOf, isSide, focusedGroup, focusGroup, moveTo, describe, openFile, openAside } from "./open.js";
import { Doc } from "./doc.js";
import { Diff } from "./diff.js";
import { keepKeys } from "./keys.js";
import { Finder } from "./find.js";
import { findDefinition, wordAt } from "./definition.js";
import { toggleFormats } from "./format.js";
import { Types } from "./types.js";
import { Trail } from "./trail.js";
import { seti } from "./seti.js";

const stop = (_e, cx) => cx.stop_propagation();

/** The editor's keys. They're bound to its own context, so they win over the text field's and Herdr's, and only in here. */
const KEYS = { "ctrl-f": "find", "ctrl-h": "replace", "ctrl-g": "line", "ctrl-\\": "split", "f3": "findnext", "shift-f3": "findprevious", "ctrl-shift-t": "reopen",
  "ctrl-tab": "next", "ctrl-shift-tab": "previous", "ctrl-pagedown": "next", "ctrl-pageup": "previous", "f12": "definition", "shift-f12": "references", "ctrl-k ctrl-i": "info", "ctrl-space": "suggest", "alt-left": "goback", "alt-right": "goforward", "f10": "menu",
  "ctrl-z": "undo", "ctrl-shift-z": "redo", "ctrl-y": "redo", "ctrl-/": "comment", "ctrl-shift-/": "comment", "ctrl-ç": "comment", "alt-up": "lineup", "alt-down": "linedown", "alt-shift-up": "copyup", "alt-shift-down": "copydown",
  "ctrl-shift-k": "deleteline", "ctrl-l": "selectline", "ctrl-shift-s": "saveas" };
/** The ones that act on the text. In the find bar's fields those keys keep their usual meaning. */
const TEXT = new Set(["undo", "redo", "cut", "copy", "paste", "selectall", "selectline", "comment", "lineup", "linedown", "copyup", "copydown", "duplicate", "deleteline"]);

/** The main editor's share of the width for a pointer at `x`, leaving both sides usable. */
export function shareAt(x, left, width) {
  const least = Math.min(0.5, 200 / width);
  return Math.max(least, Math.min(1 - least, (x - left) / width));
}

/** The editor area: the shown space's open files as tabs, over the current one. */
export default class EditorArea extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    if (props()?.closing) { this.handle.focus(); return; }
    if (props()?.saveas) {
      const { file } = props().saveas, name = file.lastIndexOf("/") + 1, dot = file.lastIndexOf(".");
      this.path = InputState.new({ value: file });
      this.path.set_selected_range({ start: name, end: dot > name ? dot : file.length });
      this.path.on("submit", (_e, cx) => this.saveAs(cx));
      this.path.focus();
      return;
    }
    this.scrolls = [ScrollHandle.new(), ScrollHandle.new()];
    this.shown = [];
    this.share = Number(localStorage.getItem("share")) || 0.5;
    this.focused = Date.now();
    this.finder = new Finder(this);
    const bindings = Object.entries(KEYS).flatMap(([keystroke, name]) => (TEXT.has(name) ? ["VscodeText", "VscodeText > Input"] : ["VscodeEditor", "VscodeEditor > Input"]).map(context => ({ keystroke, action: `vscode-editor::${name}`, context })));
    if (checking()) { cx.bind_keys(bindings); return; }
    keepKeys(cx, bindings);
    docs().clear();
    this.waiting = [];
    globalThis[Symbol.for("vscode.editorView")] = this;
    this.types = new Types(cx);
    this.trail = new Trail();
    cx.timer.every(150, () => this.trail.note(this.space()));
    cx.timer.every(60, cx => { if (this.waiting.length) cx.notify(); while (this.waiting.length) this.waiting.shift()(cx); });
    cx.timer.every(2000, cx => { for (const doc of this.visible()) if (doc.code || doc.view) doc.sync(cx); });
    cx.spawn(async cx => {
      for (;;) {
        const command = await nextCommand();
        await this.command(command, cx);
        cx.notify();
      }
    });
  }

  /** Gives the keyboard back to the current file, once a list opened from it closes. */
  back() { this.queue(() => this.doc()?.code?.focus()); }

  /** Takes an action from a file menu, to run once its popup is gone. */
  queue(work) { this.waiting.push(work); }

  /** The folder a file's path is shown from. */
  rootOf(space, file) {
    const pane = panes().find(p => p.pane === globalThis[Symbol.for("vscode.anchor")]?.get(space.id));
    return [pane?.cwd, space.folder, home()].find(dir => dir && file.startsWith(`${dir}/`));
  }

  /** The Files panel's menu, for a tab's file. */
  openMenu(space, id, tab) {
    const { file } = describe(tab);
    openOverlay({ mod: "vscode-files", kind: "popup", at: "pointer", width: 330, props: { menu: { path: file, dir: false, root: this.rootOf(space, file) ?? "", on: space.machine ?? null, tab: { id, file: tab } } } });
  }

  space() { return spaces().find(s => s.active); }
  /** The current file of a group; of the one used last by default. */
  doc(id) {
    const space = this.space(), at = space && (id ?? focusedGroup(space.id)), path = at && group(at).active;
    return path ? docs().get(docKey(at, path, space.machine)) : null;
  }
  visible() { const space = this.space(); return space ? [this.doc(space.id), this.doc(sideOf(space.id))].filter(Boolean) : []; }

  /** Loads the current file and lets go of the closed ones. */
  settle(space, id, now, cx) {
    if (checking() || !space) return;
    const open = new Set(spaces().flatMap(s => [s.id, sideOf(s.id)].flatMap(g => group(g).files.map(f => docKey(g, f, s.machine)))));
    for (const [key, doc] of docs()) if (!open.has(key)) {
      docs().delete(key);
      cx.timer.after(0, () => doc.release());
    }
    if (!now.active) return;
    const key = docKey(id, now.active, space.machine);
    if (!docs().has(key)) docs().set(key, new (describe(now.active).kind === "file" ? Doc : Diff)(id, now.active, space.machine ?? null, cx));
    const doc = docs().get(key);
    const lines = globalThis[Symbol.for("vscode.goto")], go = lines?.get(key);
    if (go && doc.code) {
      lines.delete(key);
      const all = doc.code.value().split("\n"), at = all.slice(0, Math.min(go.line, all.length) - 1).reduce((n, l) => n + l.length + 1, 0);
      cx.timer.after(10, () => doc.code?.set_selected_range({ start: at + (go.match?.at ?? 0), end: at + (go.match ? go.match.at + go.match.length : 0) }));
    }
    if (now.focus > this.focused && doc.code) {
      this.focused = now.focus;
      cx.timer.after(20, () => doc.code?.focus());
    }
  }

  /** Makes a group the one in use. Its file gets what was just typed in the other copy. */
  use(id) {
    focusGroup(id);
    this.doc(id)?.twin?.()?.push();
  }

  /** Runs an editor command, from a key or the command palette. */
  async command(name, cx) {
    const space = this.space(), doc = this.doc();
    if (name === "definition" || name === "references") this.trail.note(space, true);
    if (name === "save") await doc?.save?.(cx);
    else if (TEXT.has(name)) doc?.edit?.(name, cx);
    else if (name === "menu") globalThis[Symbol.for("vscode.menubar")]?.(0, true, true);
    else if (name === "saveas") { if (doc?.code) openOverlay({ mod: "vscode-editor", kind: "dialog", width: 560, height: 180, props: { saveas: { key: docKey(focusedGroup(space.id), doc.file, doc.on), file: doc.file, id: focusedGroup(space.id) } } }); }
    else if (name === "saveall") { for (const d of new Set([...docs().values()].filter(d => d.dirty))) if (d.dirty) await d.save(cx); }
    else if (name === "revert") { const disk = doc?.code && await readTextFile(doc.file, { on: doc.on }); if (typeof disk === "string") doc.replace(disk); }
    else if (name === "close") { const id = space && focusedGroup(space.id); if (id && group(id).active) this.close_file(space, id, group(id).active); }
    else if (name === "format") await this.format(doc, cx);
    else if (name === "wrap") this.toggleWrap();
    else if (name === "focus") doc?.code?.focus();
    else if (name === "color") for (const d of [doc, doc?.twin?.()]) d?.recolor?.();
    else if (name === "reopen") await this.reopen();
    else if (name === "definition") await this.define(doc);
    else if (name === "goback" || name === "goforward") { if (space) this.trail.go(space, name === "goback" ? -1 : 1); }
    else if (name === "references") await this.references(doc);
    else if (name === "info") await this.info(doc);
    else if (name === "suggest") await this.suggest(doc);
    else if (name === "types") await this.types.toggle(doc);
    else if (name === "prettier") toggleFormats();
    else if (name === "next" || name === "previous") this.step(name === "next" ? 1 : -1);
    else if (name === "split") this.split();
    else if (name === "findnext" || name === "findprevious") this.finder.go(name === "findnext" ? 1 : -1);
    else if (["find", "replace", "line"].includes(name) && space) this.finder.open(name, focusedGroup(space.id), cx);
  }

  /** Saves the file and formats it with the project's Prettier, whether or not that's on when saving. */
  async format(doc, cx) {
    if (!doc?.write || doc.readonly || doc.on !== null || !await doc.write(cx)) return;
    const before = doc.code.value();
    await doc.format(cx);
    if (!doc.problem && doc.code?.value() === before) notify({ title: "Sin cambios de formato", body: "El archivo ya estaba bien, o este proyecto no usa Prettier para él." });
  }

  /** Writes the text to a new file and shows it in place of the old one, which stays as it was on disk. */
  async saveAs(cx) {
    const { saveas, overlay } = props(), doc = docs().get(saveas.key), path = this.path.value().trim().replace(/^~(?=\/)/, home());
    if (!doc?.code || !path) return;
    try {
      if (!path.startsWith("/") || path.endsWith("/")) throw new Error("Escribe la ruta completa del archivo.");
      if (await readTextFile(path).then(text => text !== null, () => true)) throw new Error("Ya existe un archivo con ese nombre.");
      await exec("mkdir", ["-p", path.slice(0, path.lastIndexOf("/")) || "/"]);
      await writeTextFile(path, doc.text(), null);
    } catch (error) { this.failed = String(error?.message ?? error); cx.notify(); return; }
    closeOverlay(overlay);
    if (!doc.twin()) doc.discard();
    closeFile(saveas.id, saveas.file);
    openFile(path, true);
    globalThis[Symbol.for("vscode.filesView")]?.stale();
  }

  renderSaveAs(t) {
    const close = () => closeOverlay(props().overlay);
    return v_flex().id("save-as").size_full().p(18).gap(12).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => { if (e.key === "escape") { close(); cx.stop_propagation(); } })
      .child(div().text_size(14.5).font_semibold().text_color(t.foreground).child("Guardar como"))
      .child(Input.new(this.path).h(32).px(9).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground))
      .child(div().flex_1().text_size(12).text_color(this.failed ? t.blocked : t.dim).child(this.failed ?? "Las carpetas que no existan se crean."))
      .child(h_flex().justify_end().gap(8).child(this.button(t, "as-cancel", "Cancelar", false, close)).child(this.button(t, "as-save", "Guardar", true, cx => { cx.spawn(cx => this.saveAs(cx)); })));
  }

  /** Ctrl+click: goes to the definition of the clicked name, once the click has moved the cursor there. Nothing if it was a drag. */
  defineClicked(id, cx) {
    const doc = this.doc(id);
    if (!doc?.code) return;
    cx.timer.after(40, cx => {
      const at = doc.code?.selected_range();
      if (!at || at.start !== at.end) return;
      this.trail.note(this.space(), true);
      cx.spawn(async cx => { await this.define(doc); cx.notify(); });
    });
  }

  /** The name under the cursor, for the TypeScript server: { word, at }, or null. */
  target(doc) {
    if (!this.types.handles(doc)) return null;
    const { start, end } = doc.code.selected_range(), at = end > start ? start : end, found = wordAt(doc.code.value(), at);
    return found && { word: found.word, at };
  }

  /** Asks the TypeScript server for the definition. False when it can't tell, and then it's looked for by name. */
  async defineExactly(doc) {
    const target = this.target(doc);
    if (!target) return false;
    let result;
    try { result = await this.types.ask("definition", doc, { at: target.at }); } catch { return false; }
    if (result?.own) { await this.references(doc); return true; }
    if (!result?.found?.length) return false;
    if (result.found.length === 1) { const { file, line, at, length } = result.found[0]; openFile(file, true, line, { at, length }); }
    else this.list(target.word, result.found, doc, `${result.found.length} definiciones de «${target.word}»`);
    return true;
  }

  list(word, found, doc, title) { openOverlay({ mod: "vscode-definition", kind: "dialog", width: 720, height: Math.min(460, 70 + found.length * 44), props: { word, found: found.slice(0, 300), from: doc.file, title } }); }

  /** Lists every use of the name under the cursor. */
  async references(doc) {
    const target = this.target(doc);
    if (!target) return this.unanswered(doc);
    try {
      const result = await this.types.ask("references", doc, { at: target.at });
      if (!result) return this.unanswered(doc);
      const found = result.found.sort((a, b) => Number(b.file === doc.file) - Number(a.file === doc.file) || a.file.localeCompare(b.file) || a.line - b.line);
      if (!found.length) notify({ title: `No hay referencias a «${target.word}»` });
      else this.list(target.word, found, doc, `${found.length} ${found.length === 1 ? "referencia" : "referencias"} a «${target.word}»${found.length > 300 ? ", se ven las 300 primeras" : ""}`);
    } catch (error) { notify({ title: "No se han podido buscar las referencias", body: String(error?.message ?? error) }); }
  }

  /** Shows the type and the notes of the name under the cursor. */
  async info(doc) {
    const target = this.target(doc);
    if (!target) return this.unanswered(doc);
    try {
      const result = await this.types.ask("info", doc, { at: target.at });
      if (!result) return this.unanswered(doc);
      if (result.text) openOverlay({ mod: "vscode-types", kind: "dialog", width: 680, height: Math.min(420, 70 + 19 * result.text.split("\n").reduce((n, line) => n + 1 + Math.floor(line.length / 85), 0)), props: { info: result.text } });
      else notify({ title: `No hay información de «${target.word}»` });
    } catch (error) { notify({ title: "No se ha podido leer el tipo", body: String(error?.message ?? error) }); }
  }

  /** Offers the names that can go at the cursor. */
  async suggest(doc) {
    if (!this.types.handles(doc) || doc.readonly) return this.unanswered(doc);
    const text = doc.code.value(), at = doc.code.selected_range().end;
    try {
      const result = await this.types.ask("complete", doc, { at });
      if (!result) return this.unanswered(doc);
      if (doc.code?.value() !== text) return;
      if (!result.total) notify({ title: "No hay sugerencias aquí" });
      else { this.suggesting = { doc, text }; openOverlay({ mod: "vscode-types", kind: "dialog", width: 620, height: 400, props: { suggest: result } }); }
    } catch (error) { notify({ title: "No se han podido pedir sugerencias", body: String(error?.message ?? error) }); }
  }

  /** Writes a picked suggestion, with the import it needs, as a single change. */
  insert({ start, end, insert, more }) {
    const { doc, text } = this.suggesting ?? {};
    this.suggesting = null;
    if (!doc?.code || doc.code.value() !== text) return;
    const edits = [...more, { start, end, text: insert }].sort((a, b) => a.start - b.start), from = edits[0].start, to = Math.max(...edits.map(e => e.end));
    let out = "", at = from, cursor = 0;
    for (const e of edits) {
      out += text.slice(at, e.start) + e.text;
      at = e.end;
      if (e.start === start && e.text === insert) cursor = from + out.length;
    }
    doc.note(text);
    doc.apply({ start: from, end: to, text: out + text.slice(at, to), select: { start: cursor, end: cursor } });
  }

  /** Says why the TypeScript server has nothing to tell about a file. */
  unanswered(doc) {
    if (!doc?.code) return;
    if (this.types.state === "missing") return this.types.explain();
    if (doc.readonly) return;
    if (!this.types.handles(doc)) notify({ title: "Aquí no está disponible", body: "Funciona en archivos de TypeScript y JavaScript de este ordenador." });
  }

  /** Goes to where the name under the cursor is defined, or lists the candidates when there are several. */
  async define(doc) {
    if (!doc?.code || this.defining) return;
    this.defining = true;
    try {
      if (await this.defineExactly(doc)) return;
      const { start, end } = doc.code.selected_range(), result = await findDefinition(exec, { file: doc.file, text: doc.code.value(), at: end > start ? start : end, on: doc.on });
      if (!result) return;
      const { word, found, library } = result;
      if (library) notify({ title: `«${word}» viene de ${library}`, body: "F12 solo busca en el código del repositorio." });
      else if (!found.length) notify({ title: `No se ha encontrado la definición de «${word}»` });
      else if (found.length === 1) { const { file, line, text } = found[0], at = text.search(new RegExp(`(?<![\\w$])${word.replace(/[$]/g, "\\$")}(?![\\w$])`)); openFile(file, true, line, at < 0 ? undefined : { at, length: word.length }); }
      else openOverlay({ mod: "vscode-definition", kind: "dialog", width: 720, height: Math.min(460, 70 + found.length * 44), props: { word, found, from: doc.file } });
    } catch (error) { notify({ title: "No se ha podido buscar la definición", body: String(error?.message ?? error) }); }
    finally { this.defining = false; }
  }

  /** Opens the last closed tab again, passing over files that are gone. */
  async reopen() {
    const space = this.space(), on = space?.machine ?? null, list = [...(shared("vscode.closed")?.[space?.id] ?? [])];
    let path;
    while (list.length) {
      const last = list.pop(), what = describe(last);
      if ([space.id, sideOf(space.id)].some(g => group(g).files.includes(last))) continue;
      if (what.kind === "file" && (await exec("test", ["-f", last], { on }).catch(() => null))?.code !== 0) continue;
      path = last;
      break;
    }
    if (space) setShared("vscode.closed", { ...(shared("vscode.closed") ?? {}), [space.id]: list });
    if (path) openFile(path, true);
  }

  /** Goes to the next or previous tab of the group in use. */
  step(by) {
    const space = this.space(), id = space && focusedGroup(space.id), { files, active } = id ? group(id) : { files: [] };
    if (files.length > 1) update(id, { active: files[(files.indexOf(active) + by + files.length) % files.length], focus: Date.now() });
  }

  /** Shows the current file in the other group too. */
  split() {
    const space = this.space(), id = space && focusedGroup(space.id), path = id && group(id).active;
    if (path) openAside(path, otherSide(id));
  }

  get wrapping() { return localStorage.getItem("wrap") === "1"; }

  toggleWrap() {
    const wrap = localStorage.getItem("wrap") !== "1";
    localStorage.setItem("wrap", wrap ? "1" : "0");
    for (const doc of docs().values()) doc.code?.set_soft_wrap(wrap);
  }

  /** Closes a file, asking first when it has unsaved changes. */
  close_file(space, id, path) {
    const key = docKey(id, path, space.machine);
    if (docs().get(key)?.dirty && !group(otherSide(id)).files.includes(path)) openOverlay({ mod: "vscode-editor", kind: "dialog", width: 440, height: 170, props: { closing: key, space: id, path } });
    else { closeFile(id, path); this.stay(space.id); }
  }

  /** Keeps the keyboard in the editor after closing a tab: in the file that shows now, or in the empty area. */
  stay(space) {
    const id = focusedGroup(space);
    if (group(id).active) update(id, { focus: Date.now() }); else this.handle.focus();
  }

  /** On quit or a layout switch: unsaved text is kept for the next start. */
  async close() {
    if (props()?.closing || props()?.saveas) return;
    for (const doc of docs().values()) doc.keepDraft();
  }

  button(t, id, label, main, action) {
    return h_flex().id(id).h(28).px(12).flex_none().items_center().rounded(5).text_size(12.5).cursor_pointer()
      .bg(main ? t.solid : t.raised).text_color(main ? t.solid_foreground : t.foreground).hover(s => s.opacity(0.88))
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => action(cx)).child(label);
  }

  renderClosing(t) {
    const { closing, space, path, overlay } = props(), doc = docs().get(closing);
    const done = () => { closeOverlay(overlay); closeFile(space, path); globalThis[Symbol.for("vscode.editorView")]?.stay(space.split("|")[0]); };
    const save = cx => cx.spawn(async cx => { if (await doc?.save(cx)) done(); else closeOverlay(overlay); });
    return v_flex().id("closing").track_focus(this.handle).size_full().p(18).gap(10).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => {
        if (e.key === "enter") save(cx); else if (e.key === "escape") closeOverlay(overlay); else return;
        cx.stop_propagation();
      })
      .child(div().text_size(14.5).font_semibold().text_color(t.foreground).truncate().child(`¿Guardar los cambios de ${path.split("/").pop()}?`))
      .child(div().flex_1().child("Si no los guardas, se perderán."))
      .child(h_flex().justify_end().gap(8)
        .child(this.button(t, "cancel", "Cancelar", false, () => closeOverlay(overlay)))
        .child(this.button(t, "drop", "No guardar", false, () => { doc?.discard(); done(); }))
        .child(this.button(t, "save", "Guardar", true, save)));
  }

  tabs(t, space, id, now) {
    const at = now.files.indexOf(now.active);
    const n = isSide(id ?? "") ? 1 : 0, scroll = this.scrolls[n];
    if (`${id}|${now.active}` !== this.shown[n]) { this.shown[n] = `${id}|${now.active}`; if (at >= 0) scroll.scroll_to_item(at); }
    const item = (file, i) => {
      const what = describe(file), name = what.name, active = file === now.active, { icon, color } = seti(what.file.split("/").pop());
      const twin = now.files.some(f => f !== file && f.endsWith(`/${name}`));
      return h_flex().id(`file-tab-${file}`).relative().h_full().px(12).gap(7).flex_none().items_center().text_size(12.8).text_color(active ? t.foreground : t.muted)
        .border_r(1).border_color(t.border).bg(active ? t.background : t.canvas).when(!active, el => el.hover(s => s.bg(t.hover))).tooltip(what.tip)
        .on_mouse_down("left", (e, cx) => { stop(e, cx); this.pressed = { file, id }; if (e.click_count === 2 && now.preview === file) update(id, { preview: null }); })
        .on_mouse_up("left", () => {
          const from = this.pressed;
          this.pressed = null;
          if (from && from.id !== id) moveTo(id, from.file, i);
          else if (from && from.file !== file && now.files.includes(from.file)) {
            const files = now.files.filter(f => f !== from.file);
            files.splice(i, 0, from.file);
            update(id, { files });
          } else { this.use(id); update(id, { active: file, focus: Date.now() }); }
        })
        .on_mouse_down("right", (e, cx) => { stop(e, cx); this.openMenu(space, id, file); })
        .on_mouse_down("middle", (e, cx) => { stop(e, cx); this.close_file(space, id, file); })
        .when(active, el => el.child(div().absolute().top(0).left(0).w_full().h(1).bg(t.accent)))
        .child(svg(icon).size(19).flex_none().text_color(color))
        .child(div().min_w(0).max_w(220).truncate().when(now.preview === file, el => el.italic()).child(name))
        .when(twin, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(file.split("/").at(-2))))
        .when(Boolean(shared("vscode.dirty")?.[fileKey(file, space.machine)]), el => el.child(div().size(8).rounded(4).flex_none().bg(t.foreground)))
        .child(div().id(`file-close-${file}`).flex_none().text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Cerrar").accessibility_label("Cerrar archivo")
          .on_mouse_down("left", stop).on_mouse_up("left", stop).on_click((e, cx) => { stop(e, cx); this.close_file(space, id, file); }).child(svg("mods/pane/close.svg").size(12)));
    };
    return h_flex().h(35).w_full().flex_none().min_w(0).bg(t.canvas).items_center().on_mouse_up("left", () => { const from = this.pressed; this.pressed = null; if (from && id && from.id !== id) moveTo(id, from.file); })
      .child(h_flex().id(`file-tabs-${n}`).h_full().flex_initial().min_w(0).overflow_x_scroll().track_scroll(scroll).children(now.files.map(item)));
  }

  /** The path below the space's working folder, as VS Code shows it over an editor. */
  breadcrumbs(t, space, file) {
    const root = this.rootOf(space, file);
    const parts = (root ? file.slice(root.length + 1) : file.slice(1)).split("/"), { icon, color } = seti(parts.at(-1));
    return h_flex().h(28).flex_none().px(14).gap(5).items_center().overflow_hidden().text_size(12.5).text_color(t.dim)
      .children(parts.flatMap((part, i) => i < parts.length - 1
        ? [div().flex_none().child(part), svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none()]
        : [svg(icon).size(18).flex_none().text_color(color), div().flex_none().text_color(t.muted).child(part)]));
  }

  /** What shows with no file open. */
  welcome(t) {
    const line = (label, keys) => h_flex().gap(14).items_center().child(div().w(250).text_right().child(label)).child(div().w(250).text_color(t.muted).child(keys));
    return v_flex().flex_1().min_h(0).items_center().justify_center().gap(10).text_size(13).text_color(t.dim)
      .child(svg("mods/workspace-chrome/files.svg").size(72).text_color(t.raised)).child(div().h(8))
      .child(line("Ir a un archivo", "Ctrl + P")).child(line("Buscar en los archivos", "Ctrl + Mayús + F")).child(line("Ver todos los comandos", "Ctrl + Mayús + P")).child(line("Mostrar u ocultar la barra lateral", "Ctrl + Mayús + B"));
  }

  resize(share) { this.share = share; localStorage.setItem("share", String(share)); }

  /** The divider between the two editors. While it's dragged, a layer over both keeps the pointer from them. */
  divider(t) {
    const drop = (_e, cx) => { this.dragging = false; this.resize(this.share); cx.notify(); };
    const grip = div().id("editor-divider").absolute().top(0).left(`${this.share * 100}%`).ml(-3).w(7).h_full().flex().justify_center().cursor_col_resize()
      .on_mouse_down("left", (e, cx) => {
        cx.stop_propagation();
        this.dragging = e.click_count !== 2;
        if (!this.dragging) this.resize(0.5);
        cx.notify();
      })
      .on_mouse_up("left", drop)
      .child(div().w(this.dragging ? 3 : 1).h_full().bg(this.dragging ? t.accent : t.border)).hover(s => s.bg(t.accent + "55"));
    if (!this.dragging) return [grip];
    return [grip, div().id("editor-drag").absolute().top(0).left(0).size_full().cursor_col_resize()
      .on_mouse_move((e, cx) => {
        if (e.pressed_button !== "left") return drop(e, cx);
        this.share = shareAt(e.position.x, e.bounds.x, e.bounds.width);
        cx.stop_propagation();
        cx.notify();
      })
      .on_mouse_up("left", drop)];
  }

  /** One editor group: its tabs over its current file. */
  pane(t, space, id, cx, share = 1) {
    const now = id ? group(id) : { files: [], active: null };
    this.settle(space, id, now, cx);
    const doc = id ? this.doc(id) : null, what = now.active ? describe(now.active) : null;
    const bar = (text, ...buttons) => h_flex().flex_none().px(14).py(6).gap(8).items_center().bg(t.raised).border_b(1).border_color(t.border).text_size(12.5).text_color(t.foreground)
      .child(div().flex_1().min_w(0).child(text)).children(buttons);
    if (doc?.code && !doc.follows) { doc.follows = true; doc.code.on("focus", () => this.use(doc.space)); }
    return v_flex().id(`editor-group-${id}`).flex_1().flex_grow(share).relative().h_full().min_h(0).min_w(0).on_mouse_down("left", () => { if (id) this.use(id); })
      .child(this.tabs(t, space, id, now))
      .when(!now.active, el => el.child(this.welcome(t)))
      .when(Boolean(what), el => el.child(this.breadcrumbs(t, space, what.file)))
      .when(Boolean(doc?.conflict), el => el.child(bar("Este archivo ha cambiado en el disco mientras lo editabas.",
        this.button(t, `reload-${id}`, "Usar el del disco", false, cx => cx.spawn(async cx => { const disk = await readTextFile(doc.file); if (disk !== null) doc.replace(disk); cx.notify(); })),
        this.button(t, `overwrite-${id}`, "Sobrescribir", true, cx => cx.spawn(async cx => { await doc.save(cx, true); })))))
      .when(Boolean(doc?.problem), el => el.child(bar(doc.problem)))
      .when(Boolean(doc?.code && doc.readonly), el => el.child(bar(doc.on ? "Solo lectura: los archivos de otros ordenadores no se pueden guardar desde aquí." : "Solo lectura: este archivo mezcla finales de línea.")))
      .when(Boolean(id && this.finder?.id === id && doc?.code), el => el.child(this.finder.render(t)))
      .when(Boolean(now.active), el => el.child(doc?.view ? doc.view(t) : doc?.code
        ? v_flex().flex_1().min_h(0).min_w(0)
          .on_mouse_down("left", e => { this.follow = e.modifiers.control && e.click_count === 1 ? id : null; })
          .on_mouse_up("left", (e, cx) => { const go = this.follow === id && e.modifiers.control; this.follow = null; if (go) this.defineClicked(id, cx); })
          .child(Editor.new(doc.code).text_color(doc.ink(t)).font_family(settings().font_family ?? "JetBrains Mono").text_size(settings().font_size).flex_1().min_h(0))
        : div().p(20).text_size(13).text_color(t.dim).child(doc?.error ?? "Cargando…")));
  }

  render(cx) {
    const t = theme();
    if (props()?.closing) return this.renderClosing(t);
    if (props()?.saveas) return this.renderSaveAs(t);
    const space = this.space(), side = space && group(sideOf(space.id)).files.length > 0;
    const area = h_flex().id("editor-area").track_focus(this.handle).key_context(this.finder.typing ? "VscodeEditor" : "VscodeEditor VscodeText");
    for (const name of new Set(Object.values(KEYS))) area.on_action(`vscode-editor::${name}`, (_e, cx) => { cx.spawn(async cx => { await this.command(name, cx); cx.notify(); }); });
    return area.size_full().min_h(0).min_w(0).bg(t.background).text_color(t.foreground)
      .on_mouse_down("back", (_e, cx) => { if (space) this.trail.go(space, -1); cx.notify(); }).on_mouse_down("forward", (_e, cx) => { if (space) this.trail.go(space, 1); cx.notify(); })
      .on_key_down((e, cx) => {
        const only = e.modifiers.control && !e.modifiers.shift && !e.modifiers.alt, id = space && focusedGroup(space.id), doc = this.doc(), active = id && group(id).active;
        if (only && e.key === "s" && doc?.save) cx.spawn(async cx => { await doc.save(cx); });
        else if (only && e.key === "w" && active) this.close_file(space, id, active);
        else if (e.modifiers.alt && !e.modifiers.control && e.key === "z") this.toggleWrap();
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .relative().child(this.pane(t, space, space?.id, cx, side ? this.share : 1))
      .when(Boolean(side), el => el.child(this.pane(t, space, sideOf(space.id), cx, 1 - this.share)).children(this.divider(t)));
  }
}
