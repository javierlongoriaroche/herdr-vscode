import { View, div } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { props, closeOverlay, theme, settings } from "herdr";

const KINDS = { 2: "método", 3: "función", 4: "constructor", 5: "propiedad", 6: "variable", 7: "clase", 8: "interfaz", 9: "módulo", 10: "propiedad", 12: "valor", 13: "enumeración", 14: "palabra clave", 17: "archivo", 20: "valor", 21: "constante", 22: "tipo", 25: "tipo" };
const editor = () => globalThis[Symbol.for("vscode.editorView")];

/** Splits Markdown into its code blocks and the text around them. */
export function blocks(text) {
  return text.split(/^```.*$/m).map((part, i) => ({ code: i % 2 === 1, text: part.trim() })).filter(part => part.text);
}

/** What the TypeScript server tells: the type of a name, or the names that can go at the cursor. */
export default class TypesView extends View {
  init(_props, cx) {
    const { suggest } = props() ?? {};
    this.scroll = ScrollHandle.new();
    if (!suggest) { this.handle = cx.focus_handle(); this.handle.focus(); return; }
    this.at = 0;
    this.items = suggest.items;
    this.input = InputState.new({ value: suggest.word, placeholder: "Filtrar las sugerencias" });
    this.input.set_selected_range({ start: suggest.word.length, end: suggest.word.length });
    this.input.on("change", (_e, cx) => { cx.spawn(cx => this.filter(cx)); });
    this.input.on("submit", (_e, cx) => { cx.spawn(cx => this.pick(this.at, cx)); });
    this.input.focus();
    this.describe(cx);
  }

  close() { editor()?.back(); }

  ask(method, more) { const view = editor(); return view.types.ask(method, view.suggesting.doc, more); }

  async filter(cx) {
    const query = this.input.value().trim();
    try {
      const found = await this.ask("filter", { query });
      if (query !== this.input.value().trim()) return;
      this.items = found.items;
      this.at = 0;
      this.scroll.scroll_to_item(0);
      this.describe(cx);
    } catch (error) { this.failed = String(error?.message ?? error); }
    cx.notify();
  }

  /** Tells what the marked name is, once it's been marked for a moment. */
  describe(cx) {
    this.timer?.cancel();
    this.about = null;
    const item = this.items[this.at];
    if (item) this.timer = cx.timer.after(120, cx => cx.spawn(async cx => {
      const full = await this.ask("resolve", { index: item.index }).catch(() => null);
      if (this.items[this.at] === item) { this.about = full; cx.notify(); }
    }));
  }

  async pick(i, cx) {
    const item = this.items[i], { suggest, overlay } = props();
    if (!item || this.picking) return;
    this.picking = true;
    try {
      const { insert, more } = await this.ask("resolve", { index: item.index }), view = editor();
      view.queue(() => view.insert({ start: suggest.start, end: suggest.end, insert, more }));
      closeOverlay(overlay);
    } catch (error) { this.failed = String(error?.message ?? error); this.picking = false; cx.notify(); }
  }

  mark(at, cx) {
    if (!this.items.length) return;
    this.at = (at + this.items.length) % this.items.length;
    this.scroll.scroll_to_item(this.at);
    this.describe(cx);
    cx.notify();
  }

  renderInfo(t, text) {
    const mono = settings().font_family ?? "JetBrains Mono";
    return v_flex().id("type-info").size_full().min_h(0).p(16).gap(10).bg(t.popover).text_size(13).text_color(t.muted).track_focus(this.handle)
      .on_key_down((e, cx) => { if (e.key === "escape" || e.key === "enter") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(v_flex().id("type-text").flex_1().min_h(0).gap(10).overflow_y_scrollbar()
        .children(blocks(text).map(part => part.code ? v_flex().flex_none().font_family(mono).text_size(12.5).text_color(t.foreground).children(part.text.split("\n").map(line => div().child(line || " ")))
          : v_flex().flex_none().children(part.text.split("\n").map(line => div().child(line.replace(/[*`]{1,2}([^*`]+)[*`]{1,2}/g, "$1") || " "))))));
  }

  render() {
    const t = theme(), { info = "", suggest, overlay } = props() ?? {};
    if (!suggest) return this.renderInfo(t, info);
    const mono = settings().font_family ?? "JetBrains Mono", about = this.about;
    const row = (item, i) => h_flex().id(`suggest-${item.index}`).h(25).flex_none().px(8).gap(10).items_center().rounded(5).cursor_pointer()
      .when(i === this.at, el => el.bg(t.selected)).when(i !== this.at, el => el.hover(s => s.bg(t.hover))).on_click((_e, cx) => { cx.spawn(cx => this.pick(i, cx)); })
      .child(div().flex_1().min_w(0).truncate().font_family(mono).text_size(12.5).text_color(t.foreground).child(item.label))
      .child(div().flex_none().max_w(260).truncate().text_size(11.5).text_color(t.dim).child(item.from || KINDS[item.kind] || ""));
    return v_flex().id("suggest").size_full().min_h(0).p(8).gap(6).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(overlay);
        else if (e.key === "down") this.mark(this.at + 1, cx);
        else if (e.key === "up") this.mark(this.at - 1, cx);
        else if (e.key === "pagedown") this.mark(Math.min(this.items.length - 1, this.at + 10), cx);
        else if (e.key === "pageup") this.mark(Math.max(0, this.at - 10), cx);
        else if (e.key === "tab") cx.spawn(cx => this.pick(this.at, cx));
        else return;
        cx.stop_propagation();
      })
      .child(Input.new(this.input).h(32).flex_none().px(9).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground))
      .child(v_flex().id("suggest-list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll)
        .when(!this.items.length, el => el.child(div().px(8).py(6).text_color(t.dim).child("Nada coincide")))
        .children(this.items.map(row)))
      .child(div().id("suggest-about").h(54).flex_none().px(8).pt(6).border_t(1).border_color(t.border).overflow_hidden().text_size(12).line_height("17px").text_color(this.failed ? t.blocked : t.muted)
        .child(this.failed ?? [about?.detail?.replace(/^Add import from /, "Añade la importación de ").replace(/^Update import from /, "Amplía la importación de "), about?.about?.split("\n")[0]].filter(Boolean).join("  ·  ").slice(0, 260)));
  }
}
