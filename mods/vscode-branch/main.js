import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { props, closeOverlay, theme, checking } from "herdr";
import { branches, blocker, busyAgent, change } from "./git.js";

/** Picks the branch of a repo. */
export default class Branches extends View {
  init(_props, cx) {
    this.at = 0;
    this.list = null;
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Buscar una rama" });
    this.input.on("change", (_e, cx) => { this.at = 0; this.sure = null; cx.notify(); });
    this.input.on("submit", (_e, cx) => this.pick(this.shown()[this.at], cx));
    const { root, on } = props() ?? {};
    if (checking() || !root) return;
    this.input.focus();
    cx.spawn(async cx => {
      try { [this.list, this.why] = await Promise.all([branches(root, on), blocker(root, on)]); } catch (error) { this.list = []; this.why = String(error?.message ?? error); }
      cx.notify();
    });
  }

  shown() {
    const words = this.input.value().toLowerCase().split(/\s+/).filter(Boolean);
    return (this.list ?? []).filter(b => words.every(w => b.name.toLowerCase().includes(w))).slice(0, 200);
  }

  pick(branch, cx) {
    const { root, on, overlay } = props();
    if (!branch || branch.current || branch.elsewhere || this.why || this.busy) return;
    if (busyAgent(root, on) && this.sure !== branch.name) { this.sure = branch.name; cx.notify(); return; }
    this.busy = true;
    this.error = null;
    cx.spawn(async cx => {
      try { await change(root, on, branch); globalThis[Symbol.for("vscode.worktrees")]?.(); globalThis[Symbol.for("vscode.changesView")]?.again(); closeOverlay(overlay); } catch (error) { this.error = String(error?.message ?? error).slice(0, 400); }
      this.busy = false;
      cx.notify();
    });
    cx.notify();
  }

  render() {
    const t = theme(), { root = "", overlay } = props() ?? {}, list = this.shown();
    const move = by => { if (list.length) { this.at = (this.at + by + list.length) % list.length; this.sure = null; this.scroll.scroll_to_item(this.at); } };
    const note = this.error ?? this.why ?? (this.sure ? `Hay un agente trabajando en este repositorio. Pulsa otra vez para cambiar a ${this.sure}.` : this.busy ? "Cambiando de rama…" : null);
    return v_flex().id("branches").size_full().min_h(0).p(7).gap(6).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(overlay); else if (e.key === "down") move(1); else if (e.key === "up") move(-1); else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(div().px(4).text_size(12).text_color(t.dim).child(`Rama de ${root.split("/").pop()}`))
      .child(h_flex().h(30).flex_none().px(9).items_center().rounded(4).border_1().border_color(t.accent).bg(t.input).child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .when(Boolean(note), el => el.child(div().px(6).text_size(12).text_color(this.busy && !this.error ? t.muted : t.blocked).child(note)))
      .child(v_flex().id("branch-list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).children(list.map((b, i) => {
        const off = b.elsewhere || (this.why && !b.current);
        return h_flex().id(`branch-${b.remote ?? ""}/${b.name}`).h(27).flex_none().px(8).gap(7).items_center().rounded(5).when(!off, el => el.cursor_pointer()).when(i === this.at, el => el.bg(t.selected)).when(i !== this.at, el => el.hover(s => s.bg(t.hover)))
          .tooltip(b.elsewhere ? `Abierta en ${b.elsewhere}` : b.name).on_click((_e, cx) => { this.at = i; this.pick(b, cx); })
          .child(svg(`mods/workspace-chrome/${b.current ? "check" : "git-branch"}.svg`).size(13).flex_none().text_color(b.current ? t.accent : t.dim))
          .child(div().flex_1().min_w(0).truncate().text_color(off ? t.dim : t.foreground).child(b.name))
          .child(div().flex_none().text_size(11).text_color(t.dim).child(b.current ? "actual" : b.elsewhere ? "en otro worktree" : b.remote ?? ""));
      })).when(!list.length, el => el.child(div().p(8).text_color(t.dim).child(this.list === null ? "Leyendo las ramas…" : "Ninguna rama coincide"))));
  }
}
