import { div } from "gpui-kit";
import { h_flex, v_flex, Input, InputState } from "gpui-base";
import { closeOverlay, openOverlay, props } from "herdr";
import { openFile } from "./open.js";
import { menuFor, programsFor, perform, trash, rename, create, moveInto, outermost, each, base, parent } from "./actions.js";

const ROW = 27, GAP = 9;
/** Closes this popup and runs an action. Its tasks end with it, so the editor, which always shows, does the work. */
function leave(item, cx) {
  const view = globalThis[Symbol.for("vscode.editorView")];
  closeOverlay(props().overlay);
  if (view) view.queue(cx => perform(item, cx)); else perform(item, cx);
}
const refresh = () => globalThis[Symbol.for("vscode.filesView")]?.stale();

/** Drops the separators left with nothing on one side. */
const tidy = items => items.filter((x, i, all) => x || (i > 0 && all[i - 1] && all.slice(i + 1).some(Boolean)));

/** Opens the menu of a file or folder at the pointer. */
export function openMenu(target) {
  openOverlay({ mod: "vscode-files", kind: "popup", at: "pointer", width: 330, props: { menu: target } });
}

const button = (t, id, label, main, action) => h_flex().id(id).h(28).px(12).items_center().rounded(5).text_size(12.5).cursor_pointer().bg(main ? t.solid : t.raised).text_color(main ? t.solid_foreground : t.foreground)
  .hover(s => s.opacity(0.88)).on_click((_e, cx) => action(cx)).child(label);

/** Asks for a name: a file's new one, or that of a new file or folder. */
export class NameDialog {
  constructor({ kind, path, folder, on }, cx) {
    const name = kind === "rename" ? base(path) : "", dot = name.lastIndexOf(".");
    Object.assign(this, { kind, path, folder, on });
    this.focus = cx.focus_handle();
    this.input = InputState.new({ value: name, placeholder: kind === "folder" ? "nombre" : "nombre.ts" });
    this.input.set_selected_range({ start: 0, end: dot > 0 ? dot : name.length });
    this.input.on("submit", (_e, cx) => this.go(cx));
    this.input.focus();
  }

  get title() { return this.kind === "rename" ? `Cambiar nombre de «${base(this.path)}»` : `${this.kind === "folder" ? "Nueva carpeta" : "Nuevo archivo"} en «${base(this.folder)}»`; }

  go(cx) {
    const name = this.input.value(), { kind, path, folder, on } = this;
    if (!name.trim()) return;
    leave({ label: this.title, run: async () => {
      if (kind === "rename") await rename(path, name, on);
      else {
        const made = await create(folder, name, kind === "folder", on);
        if (kind === "file") openFile(made, true);
        globalThis[Symbol.for("vscode.filesView")]?.reveal(made);
      }
      refresh();
    } }, cx);
  }

  render(t) {
    const close = () => closeOverlay(props().overlay);
    return v_flex().id("name-file").track_focus(this.focus).size_full().p(18).gap(12).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => { if (e.key === "escape") { close(); cx.stop_propagation(); } })
      .child(div().text_size(14.5).font_semibold().text_color(t.foreground).truncate().child(this.title))
      .child(Input.new(this.input).h(32).px(9).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground))
      .child(div().flex_1().text_size(12).text_color(t.dim).child(this.kind === "rename" ? "" : "Con «/» se crean también las carpetas intermedias."))
      .child(h_flex().justify_end().gap(8).child(button(t, "name-cancel", "Cancelar", false, close)).child(button(t, "name-go", this.kind === "rename" ? "Cambiar nombre" : "Crear", true, cx => this.go(cx))));
  }
}

/** Asks before sending items to the trash or moving them to a folder. */
export class AskDialog {
  constructor({ kind, paths, dir, folder, on }, cx) {
    Object.assign(this, { kind, paths: outermost(paths), dir, folder, on });
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  go(cx) {
    const { kind, paths, folder, on } = this;
    leave({ label: kind === "move" ? "Mover" : "Eliminar", run: async () => { try { await (kind === "move" ? moveInto(paths, folder, on) : each(paths, trash)); } finally { refresh(); } } }, cx);
  }

  render(t) {
    const close = () => closeOverlay(props().overlay), move = this.kind === "move", many = this.paths.length > 1, what = many ? `${this.paths.length} elementos` : `«${base(this.paths[0])}»`;
    return v_flex().id("ask-files").track_focus(this.focus).size_full().p(18).gap(10).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => { if (e.key === "enter") this.go(cx); else if (e.key === "escape") close(); else return; cx.stop_propagation(); })
      .child(div().text_size(14.5).font_semibold().text_color(t.foreground).truncate().child(move ? `¿Mover ${what} a «${base(this.folder)}»?` : `¿Eliminar ${what}${this.dir && !many ? " y todo su contenido" : ""}?`))
      .child(div().flex_1().truncate().child(many ? this.paths.map(base).join(", ") : move ? `Ahora está en «${base(parent(this.paths[0]))}».` : "Puedes restaurarlo desde la papelera."))
      .child(h_flex().justify_end().gap(8).child(button(t, "ask-cancel", "Cancelar", false, close)).child(button(t, "ask-go", move ? "Mover" : "Mover a la papelera", true, cx => this.go(cx))));
  }
}

/** The menu as drawn in its popup. */
export class FileMenu {
  constructor(target, cx) {
    this.items = tidy(target.page === "with" ? programsFor(target.path) : menuFor(target));
    this.at = -1;
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  pick(item, cx) { leave(item, cx); }

  step(by) {
    do this.at = (this.at + by + this.items.length) % this.items.length; while (!this.items[this.at]);
  }

  render(t) {
    return v_flex().id("file-menu").track_focus(this.focus).w_full().min_h(0).p(5).bg(t.popover).text_size(13).text_color(t.foreground)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "down") this.step(1);
        else if (e.key === "up") { if (this.at < 0) this.at = 0; this.step(-1); }
        else if (e.key === "enter" && this.items[this.at]) this.pick(this.items[this.at], cx);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(this.items.map((item, i) => !item ? div().h(1).mx(6).my(4).flex_none().bg(t.border)
        : h_flex().id(`file-menu-${item.id}`).h(ROW).px(12).gap(16).flex_none().items_center().rounded(5).cursor_pointer().when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.selected))
          .on_click((_e, cx) => this.pick(item, cx))
          .child(div().flex_1().min_w(0).truncate().child(item.label)).when(Boolean(item.hint), el => el.child(div().flex_none().text_size(12).text_color(t.dim).child(item.hint)))));
  }
}
