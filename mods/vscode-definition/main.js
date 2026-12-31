import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { props, closeOverlay, theme } from "herdr";
import { openFile } from "./open.js";
import { seti } from "./seti.js";

/** The places a name may be defined in, when there are several to choose from. */
export default class Definitions extends View {
  init(_props, cx) {
    this.at = 0;
    this.scroll = ScrollHandle.new();
    this.handle = cx.focus_handle();
    this.handle.focus();
  }

  close() { globalThis[Symbol.for("vscode.editorView")]?.back(); }

  pick(item) {
    const { word, overlay } = props(), at = item.at ?? item.text.search(new RegExp(`(?<![\\w$])${word.replace(/[$]/g, "\\$")}(?![\\w$])`));
    closeOverlay(overlay);
    openFile(item.file, true, item.line, at < 0 ? undefined : { at, length: item.length ?? word.length });
  }

  render() {
    const t = theme(), { word = "", found = [], from = "", title } = props() ?? {};
    // Paths are shown from the folder they all share.
    const all = [from, ...found.map(f => f.file)].filter(Boolean).map(f => f.split("/")), same = all[0]?.findIndex((p, i) => all.some(a => a[i] !== p)) ?? 0, skip = same < 0 ? 0 : same;
    const move = by => { this.at = Math.max(0, Math.min(found.length - 1, this.at + by)); this.scroll.scroll_to_item(this.at); };
    const row = (item, i) => {
      const parts = item.file.split("/"), name = parts.at(-1), { icon, color } = seti(name);
      return v_flex().id(`definition-${i}`).h(42).flex_none().px(8).justify_center().rounded(5).cursor_pointer()
        .when(i === this.at, el => el.bg(t.selected)).when(i !== this.at, el => el.hover(s => s.bg(t.hover))).on_click(() => this.pick(item))
        .child(h_flex().gap(6).items_center().child(svg(icon).size(17).flex_none().text_color(color)).child(div().flex_none().text_color(t.foreground).child(`${name}:${item.line}`))
          .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(parts.slice(skip, -1).join("/"))))
        .child(div().pl(23).truncate().text_size(12).text_color(t.muted).child(item.text.trim()));
    };
    return v_flex().id("definitions").size_full().min_h(0).p(8).gap(6).bg(t.popover).text_size(13).track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "enter" && found[this.at]) this.pick(found[this.at]);
        else if (e.key === "down") move(1);
        else if (e.key === "up") move(-1);
        else if (e.key === "pagedown") move(8);
        else if (e.key === "pageup") move(-8);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().px(8).py(2).flex_none().text_color(t.muted).child(title ?? `${found.length} definiciones posibles de «${word}»`))
      .child(v_flex().id("definition-list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).children(found.map(row)));
  }
}
