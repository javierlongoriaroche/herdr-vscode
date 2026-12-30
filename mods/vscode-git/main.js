import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { closeOverlay, props, theme, checking } from "herdr";
import { menu, stateOf, perform, log } from "./ops.js";
import { questionOf } from "./ask.js";

const ROW = 25, LINE = 9, WIDTH = 230, SUB = 330, TALL = 440;
const tall = items => items.reduce((sum, x) => sum + (x ? ROW : LINE), 12);
const button = (t, id, label, main, action) => h_flex().id(id).h(28).px(12).items_center().rounded(5).text_size(12.5).cursor_pointer().bg(main ? t.solid : t.raised).text_color(main ? t.solid_foreground : t.foreground)
  .hover(s => s.opacity(0.88)).on_click((_e, cx) => action(cx)).child(label);

/** The source control menu, its questions and Git's output, each in its own popup. */
export default class Git extends View {
  init(_props, cx) {
    const { menu: at, ask, output } = props() ?? {};
    this.focus = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.at = -1; this.open = null; this.sub = -1;
    if (checking()) return;
    if (at) { this.focus.focus(); cx.spawn(async cx => { this.state = await stateOf(at).catch(() => null); cx.notify(); }); }
    if (output) { this.focus.focus(); cx.timer.every(500, cx => cx.notify()); cx.timer.after(60, () => this.scroll.scroll_to_item(Math.max(0, log.length - 1))); }
    if (ask) this.question(questionOf(ask), cx);
  }

  question(q, cx) {
    if (!q) { closeOverlay(props().overlay); return; }
    this.q = q;
    q.beat = Date.now();
    cx.timer.every(200, () => { q.beat = Date.now(); });
    if (q.spec.kind === "confirm") { this.focus.focus(); return; }
    this.at = 0;
    this.input = InputState.new({ value: q.spec.value ?? "", placeholder: q.spec.placeholder ?? "" });
    this.input.on("change", (_e, cx) => { this.at = 0; cx.notify(); });
    this.input.on("submit", () => this.answer(q.spec.kind === "pick" ? this.found()[this.at] : this.input.value()));
    if (q.spec.value) this.input.set_selected_range({ start: 0, end: q.spec.value.length });
    this.input.focus();
  }

  answer(value) {
    const { spec } = this.q;
    if (value === undefined || (spec.kind === "text" && !spec.optional && !value.trim())) return;
    this.q.answer = value;
    closeOverlay(props().overlay);
  }

  found() {
    const words = this.input.value().toLowerCase().split(/\s+/).filter(Boolean);
    return this.q.spec.items.filter(x => words.every(w => `${x.label} ${x.hint ?? ""} ${x.id}`.toLowerCase().includes(w))).slice(0, 200);
  }

  /** Closes the menu and runs the item from the editor, which always shows: what a popup starts ends with it. */
  pick(item, cx) {
    if (!item || item.off) return;
    const at = props().menu, view = globalThis[Symbol.for("vscode.editorView")];
    closeOverlay(props().overlay);
    view?.queue(cx => { cx.spawn(cx => perform(cx, at, item)); });
  }

  step(items, at, by) {
    for (let n = 0, i = at < 0 && by < 0 ? 0 : at; n < items.length; n++) { i = (i + by + items.length) % items.length; if (items[i] && !items[i].off) return i; }
    return at;
  }

  renderMenu(t) {
    const items = menu(props().menu, this.state), close = () => closeOverlay(props().overlay), sub = this.open === null ? null : items[this.open];
    const line = () => div().h(1).my(4).flex_none().bg(t.border);
    const row = (item, i, on, over, click) => h_flex().id(`git-${item.id}`).h(ROW).pl(12).pr(8).gap(10).flex_none().items_center().rounded(4).text_color(item.off ? t.dim : t.foreground).when(Boolean(item.off), el => el.opacity(0.6)).when(on, el => el.bg(t.selected))
      .on_mouse_move((_e, cx) => { if (!on) { over(); cx.notify(); } }).when(!item.off, el => el.cursor_pointer().on_click((_e, cx) => { click(cx); cx.notify(); }))
      .child(div().flex_1().min_w(0).truncate().child(item.label)).when(Boolean(item.items), el => el.child(svg("mods/workspace-chrome/chevron-right.svg").size(13).flex_none().text_color(t.dim)));
    const box = (id, width) => v_flex().id(id).absolute().w(width).p(5).rounded(7).border_1().border_color(t.border).bg(t.popover).shadow_lg().on_mouse_down("left", (_e, cx) => cx.stop_propagation());
    const show = i => { this.at = i; this.open = items[i].items ? i : null; this.sub = -1; };
    const top = sub ? Math.max(0, Math.min(tall(items.slice(0, this.open)) - 12, TALL - tall(sub.items))) : 0;
    return div().id("git-menu").track_focus(this.focus).relative().w(WIDTH + SUB + 4).h(TALL).text_size(12.5).on_mouse_down("left", close)
      .on_key_down((e, cx) => {
        const inside = sub && this.sub >= 0;
        if (e.key === "escape") close();
        else if (e.key === "down" || e.key === "up") { const by = e.key === "down" ? 1 : -1; if (inside) this.sub = this.step(sub.items, this.sub, by); else show(this.step(items, this.at, by)); }
        else if (e.key === "left") this.sub = -1;
        else if (e.key === "right" || (e.key === "enter" && !inside && items[this.at]?.items)) { if (sub && !inside) this.sub = this.step(sub.items, -1, 1); }
        else if (e.key === "enter") this.pick(inside ? sub.items[this.sub] : items[this.at], cx);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(box("git-main", WIDTH).top(0).left(0).children(items.map((x, i) => x ? row(x, i, i === this.at, () => show(i), cx => x.items ? show(i) : this.pick(x, cx)) : line())))
      .when(Boolean(sub), el => el.child(box("git-sub", SUB).top(top).left(WIDTH + 2).children(sub.items.map((x, i) => x ? row(x, i, i === this.sub, () => { this.sub = i; }, cx => this.pick(x, cx)) : line()))));
  }

  renderAsk(t) {
    const { spec } = this.q, close = () => { this.q.answer = null; closeOverlay(props().overlay); }, pick = spec.kind === "pick", list = pick ? this.found() : [];
    const field = () => Input.new(this.input).h(32).flex_none().px(9).rounded(5).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground);
    return v_flex().id("git-ask").track_focus(this.focus).size_full().min_h(0).p(pick ? 12 : 18).gap(pick ? 8 : 11).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => {
        const move = by => { if (list.length) { this.at = (this.at + by + list.length) % list.length; this.scroll.scroll_to_item(this.at); } };
        if (e.key === "escape") close(); else if (pick && e.key === "down") move(1); else if (pick && e.key === "up") move(-1); else if (spec.kind === "confirm" && e.key === "enter") this.answer(true); else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().flex_none().text_size(pick ? 13 : 14.5).font_semibold().text_color(t.foreground).truncate().child(spec.title))
      .when(!pick && Boolean(spec.body), el => el.child(div().child(spec.body)))
      .when(spec.kind !== "confirm", el => el.child(field()))
      .when(pick, el => el.child(v_flex().id("git-list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).children(list.map((x, i) => h_flex().id(`pick-${x.id}`).h(27).flex_none().px(8).gap(8).items_center().rounded(5).cursor_pointer().when(i === this.at, el => el.bg(t.selected)).when(i !== this.at, el => el.hover(s => s.bg(t.hover)))
        .tooltip(x.id).on_click(() => this.answer(x)).when(Boolean(x.icon), el => el.child(svg(`mods/workspace-chrome/${x.icon}.svg`).size(13).flex_none().text_color(t.dim)))
        .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(x.label)).child(div().flex_none().text_size(11).text_color(t.dim).child(x.hint ?? ""))))
        .when(!list.length, el => el.child(div().p(8).text_color(t.dim).child("Nada coincide")))))
      .when(!pick, el => el.child(div().flex_1()).child(h_flex().flex_none().justify_end().gap(8).child(button(t, "git-no", "Cancelar", false, close)).child(button(t, "git-yes", spec.go, true, () => this.answer(spec.kind === "confirm" ? true : this.input.value())))));
  }

  renderOutput(t) {
    return v_flex().id("git-output").track_focus(this.focus).size_full().min_h(0).p(14).gap(8).bg(t.popover).text_size(12).text_color(t.muted)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(props().overlay); cx.stop_propagation(); } })
      .child(h_flex().flex_none().items_center().child(div().flex_1().text_size(14.5).font_semibold().text_color(t.foreground).child("Salida de Git"))
        .child(button(t, "git-copy", "Copiar", false, cx => cx.write_to_clipboard(log.map(x => `$ git ${x.args.join(" ")}\n${x.out}`).join("\n\n")))))
      .child(v_flex().id("git-log").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).font_family("monospace").children(log.map((x, i) => v_flex().id(`log-${i}`).flex_none().pb(10)
        .child(div().text_color(x.code === 0 ? t.ansi2 : x.code === null ? t.foreground : t.ansi1).child(`${new Date(x.at).toTimeString().slice(0, 8)} ${x.root.split("/").pop()} $ git ${x.args.join(" ")}${x.ms === undefined ? " …" : ` [${x.ms} ms]`}`))
        .children(x.out.split("\n").slice(-200).filter(Boolean).map(l => div().child(l)))))
        .when(!log.length, el => el.child(div().text_color(t.dim).child("Aquí aparece lo que Git responde a las opciones del menú."))));
  }

  render() {
    const t = theme(), p = props() ?? {};
    return p.output ? this.renderOutput(t) : this.q ? this.renderAsk(t) : p.menu ? this.renderMenu(t) : div();
  }
}
