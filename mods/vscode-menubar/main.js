import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, props, theme, checking, notify } from "herdr";
import { menus, scripts } from "./items.js";

const NAMES = 19;

/** The menu bar while a menu is open: it covers the one in the title bar, so moving over another name opens it. */
export default class MenuBar extends View {
  init(_props, cx) {
    this.menu = props()?.open ?? 0;
    this.at = props()?.key ? 0 : -1;
    this.focus = cx.focus_handle();
    if (checking()) return;
    this.focus.focus();
    cx.spawn(async cx => { this.found = await scripts().catch(() => null); cx.notify(); });
  }

  all() { return menus(Boolean(props()?.editor), this.found); }

  show(menu, at, cx) { this.menu = menu; this.at = at; cx.notify(); }

  /** Closes the menu and runs the item. The editor, which always shows, does the work: what this popup starts ends with it. */
  pick(item, cx) {
    if (!item || item.off) return;
    const view = globalThis[Symbol.for("vscode.editorView")], work = cx => cx.spawn(async cx => {
      try { await item.run(cx); } catch (error) { notify({ title: item.label, body: String(error?.message ?? error).slice(0, 300), level: "error" }); }
    });
    closeOverlay(props().overlay);
    if (view) view.queue(work); else work(cx);
  }

  /** Moves to the next item that can be picked. */
  step(items, by) {
    let at = this.at < 0 && by < 0 ? 0 : this.at;
    for (let n = 0; n < items.length; n++) {
      at = (at + by + items.length) % items.length;
      if (items[at] && !items[at].off) { this.at = at; return; }
    }
  }

  render() {
    const t = theme(), all = this.all(), { items } = all[this.menu], close = () => closeOverlay(props().overlay);
    const row = (item, i) => !item ? div().h(1).my(4).flex_none().bg(t.border)
      : h_flex().id(`menu-${i}-${item.id}`).h(25).pr(14).flex_none().items_center().rounded(4).text_color(item.off ? t.dim : t.foreground).when(Boolean(item.off), el => el.opacity(0.6))
        .when(!item.off, el => el.cursor_pointer().when(i === this.at, el => el.bg(t.selected)).on_mouse_move((_e, cx) => { if (this.at !== i) { this.at = i; cx.notify(); } }).on_click((_e, cx) => this.pick(item, cx)))
        .child(div().w(28).flex_none().flex().justify_center().when(Boolean(item.checked), el => el.child(svg("mods/workspace-chrome/check.svg").size(13))))
        .child(div().flex_1().min_w(0).truncate().child(item.label)).when(Boolean(item.hint), el => el.child(div().pl(28).flex_none().text_color(t.dim).child(item.hint)));
    return div().id("menubar").track_focus(this.focus).w(props()?.width ?? 800).h(props()?.height ?? 600).text_size(12.5)
      .on_mouse_down("left", close)
      .on_key_down((e, cx) => {
        if (e.key === "escape" || e.key === "f10") close();
        else if (e.key === "down") this.step(items, 1);
        else if (e.key === "up") this.step(items, -1);
        else if (e.key === "left" || e.key === "right") this.show((this.menu + (e.key === "right" ? 1 : -1) + all.length) % all.length, 0, cx);
        else if (e.key === "enter" || e.key === "space") this.pick(items[this.at], cx);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(NAMES).items_center().children(all.map((menu, i) => div().relative().flex_none()
        .child(div().id(`bar-${i}`).h(NAMES).px(8).flex().items_center().rounded(5).cursor_pointer().bg(i === this.menu ? t.hover : t.raised).text_color(i === this.menu ? t.foreground : t.muted)
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); if (i === this.menu) close(); else this.show(i, -1, cx); })
          .on_mouse_move((_e, cx) => { if (i !== this.menu) this.show(i, -1, cx); }).child(menu.label))
        .when(i === this.menu, el => el.child(v_flex().id("menu-items").absolute().top(NAMES + 4).left(0).w(355).max_h((props()?.height ?? 600) - 40).overflow_y_scroll().p(5).rounded(7).border_1().border_color(t.border).bg(t.popover).shadow_lg()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).children(items.map(row)))))));
  }
}
