import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { shared, setShared, run, theme, checking, window, layout } from "herdr";
import { activeDoc, openFile } from "./open.js";
import { lint } from "./eslint.js";

/** Whether this panel is showing. */
function open(node = layout()) {
  return node?.id === "problems" ? !node.hidden : (node?.children ?? []).some(child => !child.hidden && open(child));
}

/** What ESLint says about the file in the editor. It only runs while this panel is open. */
export default class Problems extends View {
  init(_props, cx) {
    // Results by file, for the text they were made from: going back to a tab doesn't check it again.
    this.seen = new Map();
    this.busy = null;
    if (!checking()) cx.timer.every(300, cx => this.look(cx));
  }

  /** Checks the shown file when it's new here or has been saved since. One check at a time. */
  look(cx) {
    if (!open() || window()?.active === false) return;
    const doc = activeDoc(), file = doc?.code ? doc : null, dirty = Boolean(file?.dirty);
    if (file?.key !== this.key || dirty !== this.dirty) { this.key = file?.key; this.file = file?.file; this.dirty = dirty; cx.notify(); }
    if (file && !this.busy && !file.saving && !file.formatting && this.seen.get(file.key)?.base !== file.base) this.check(file, cx);
    this.tell();
  }

  check(doc, cx) {
    const { key, file, on, base } = doc, turn = this.busy = { key };
    cx.notify();
    cx.spawn(async cx => {
      const result = await lint(file, on);
      this.seen.delete(key);
      this.seen.set(key, { base, ...result });
      if (this.seen.size > 40) this.seen.delete(this.seen.keys().next().value);
      if (this.busy === turn) this.busy = null;
      this.tell();
      cx.notify();
    });
  }

  /** Passes the counts on to the status bar. */
  tell() {
    const now = shared("vscode.problems") ?? {}, list = this.key ? this.seen.get(this.key)?.problems : null;
    const errors = list ? list.filter(p => p.error).length : null, warnings = list ? list.length - errors : null;
    if (now.errors !== errors || now.warnings !== warnings) setShared("vscode.problems", { errors, warnings });
  }

  render() {
    const t = theme(), now = this.key ? this.seen.get(this.key) : null, list = now?.problems ?? [], working = Boolean(this.key) && this.busy?.key === this.key;
    const errors = list.filter(p => p.error).length, warnings = list.length - errors, some = (n, one, many) => `${n} ${n === 1 ? one : many}`;
    const button = (id, icon, tip, action) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).accessibility_label(tip).on_click(action).child(svg(icon).size(12));
    const empty = !this.key ? "Abre un archivo para revisarlo" : now?.note ?? (now ? "Sin problemas" : "Revisando con ESLint…");
    const row = (p, i) => h_flex().id(`problem-${i}`).h(24).flex_none().px(8).gap(8).items_center().rounded(4).cursor_pointer().hover(s => s.bg(t.hover)).tooltip(`${p.text}${p.rule ? `\n${p.rule}` : ""}`)
      .on_click(() => openFile(this.file, true, p.line, { at: p.column - 1, length: p.length }))
      .child(div().w(32).flex_none().text_size(11).text_color(p.error ? t.ansi1 : t.ansi3).child(p.error ? "Error" : "Aviso"))
      .child(div().min_w(0).truncate().child(p.text))
      .child(div().flex_shrink(20).min_w(0).truncate().text_size(11.5).text_color(t.dim).child(p.rule))
      .child(div().flex_1()).child(div().flex_none().text_size(11.5).text_color(t.dim).child(`Ln ${p.line}, Col ${p.column}`));
    return v_flex().id("problems").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.5)
      .child(h_flex().h(30).flex_none().pl(14).pr(8).gap(8).items_center()
        .child(div().font_medium().child("Problemas"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child([this.file?.split("/").pop(), now?.problems && list.length ? `${some(errors, "error", "errores")}, ${some(warnings, "aviso", "avisos")}` : null,
          working && now ? "revisando…" : null, this.dirty ? "se vuelve a revisar al guardar" : null].filter(Boolean).join(" · ")))
        .child(button("problems-close", "mods/pane/close.svg", "Cerrar (Ctrl+Mayús+M)", () => run("layout.hide", { id: "problems" }))))
      .child(v_flex().id("problems-list").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(6)
        .children(list.map(row)).when(!list.length, el => el.child(div().px(8).py(4).text_color(t.dim).child(empty))));
  }
}
