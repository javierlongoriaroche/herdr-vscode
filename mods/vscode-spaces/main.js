import { View, div } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { checking, props, run, spaces, theme } from "herdr";
import { SpaceMenu, icon } from "./menus.js";
import { SpaceList } from "./spaces.js";

/** The spaces, as in Herdr's sidebar, with a section for the hidden ones. */
export default class Spaces extends View {
  init(_props, cx) {
    if (props()?.menu) { this.menu = new SpaceMenu(props(), cx); return; }
    this.list = new SpaceList(cx, !checking());
    this.scroll = ScrollHandle.new();
  }

  /** Keeps the space in use in sight. */
  reveal() { if (this.list.activeAt >= 0) this.scroll.scroll_to_item(this.list.activeAt); }

  cancelDrag(cx) {
    if (this.list.pressed === null) return;
    this.list.pressed = this.list.over = null;
    cx.notify();
  }

  render() {
    const t = theme();
    if (this.menu) return this.menu.render(t);
    const all = spaces(), rows = this.list.rows(t, false, all), active = all.find(s => s.active)?.id;
    if (active !== this.revealed || this.list.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.list.activeAt;
      this.reveal();
    }
    return v_flex().size_full().min_h(0).text_size(13)
      .on_window_mouse_move((e, cx) => { if (e.pressed_button !== "left") this.cancelDrag(cx); })
      .child(h_flex().h(30).flex_none().mt(1).mx(8).px(8).items_center().justify_between().text_size(11.5).font_medium().text_color(t.dim).child("Spaces")
        .child(h_flex().id("new-space").size(26).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
          .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("New space")
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click(() => run("space.new")).child(icon("plus", 15))))
      .child(v_flex().id("space-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll)
        .on_size_change((_size, cx) => { if (this.list.activeAt >= 0) { this.reveal(); cx.notify(); } })
        .on_mouse_up("left", (_e, cx) => this.cancelDrag(cx))
        .children(rows));
  }
}
