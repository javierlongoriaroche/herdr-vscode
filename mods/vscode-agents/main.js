import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, checking, openOverlay, props, theme } from "herdr";
import { AgentList, groupedBySpace } from "./agents.js";
import { AskClose } from "./close.js";

/** The agents of every space, as in Herdr's sidebar, with a button to close each one. */
export default class Agents extends View {
  init(_props, cx) {
    if (props()?.ask) this.ask = new AskClose(props().ask, cx);
    else this.list = new AgentList(cx, !checking());
  }

  heading(t) {
    const all = agents(), grouped = groupedBySpace(), needs = grouped ? all.filter(a => a.status === "blocked").length : 0;
    return h_flex().h(30).flex_none().mx(8).mt(6).px(8).items_center().justify_between().text_size(11.5).font_medium().text_color(t.dim)
      .child(h_flex().gap(6).items_center().child("Agents")
        .when(all.length > 0, el => el.child(div().opacity(0.8).child(String(all.length))))
        .when(needs > 0, el => el.child(div().text_color(t.blocked).child(`${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(h_flex().id("agent-sort").size(26).flex_none().items_center().justify_center().rounded(7).cursor_pointer()
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(`Sort agents: ${grouped ? "Grouped by space" : "Priority"}`)
        .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
        .on_click(() => openOverlay({ mod: "agents", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
        .child(svg(`mods/workspace-chrome/${grouped ? "layers" : "clock"}.svg`).size(15)));
  }

  render() {
    const t = theme();
    if (this.ask) return this.ask.render(t);
    return v_flex().size_full().min_h(0).text_size(13).child(this.heading(t))
      .when(agents().length === 0, el => el.child(div().px(16).text_size(12).line_height("18px").text_color(t.dim)
        .tooltip("Older versions and agents inside tmux may not report it.")
        .child("Agents show up here once they report their status.")))
      .child(v_flex().id("agent-list").flex_1().min_h(0).px(8).overflow_y_scrollbar().mode("hover").children(this.list.rows(t, false)));
  }
}
