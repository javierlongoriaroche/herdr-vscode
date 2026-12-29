import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, shared, setShared, spaces, run, theme, checking, window } from "herdr";
import { openFile, inCommit } from "./open.js";

const ago = (seconds) => {
  const d = Date.now() / 1000 - seconds;
  return d < 3600 ? `${Math.max(1, Math.round(d / 60))} min` : d < 86400 ? `${Math.round(d / 3600)} h` : d < 86400 * 60 ? `${Math.round(d / 86400)} d` : d < 86400 * 730 ? `${Math.round(d / 86400 / 30)} meses` : `${Math.round(d / 86400 / 365)} años`;
};

/** The commits that touched a file; each opens what it changed. */
export default class Timeline extends View {
  init(_props, cx) {
    this.commits = null;
    if (!checking()) cx.timer.every(10000, cx => { if (this.path && window()?.active !== false) this.load(cx); });
  }

  load(cx) {
    const path = this.path, on = spaces().find(s => s.active)?.machine ?? null, cwd = path.slice(0, path.lastIndexOf("/")) || "/";
    cx.spawn(async cx => {
      try {
        const [log, status, top] = await Promise.all([
          exec("git", ["-c", "core.quotePath=false", "log", "--follow", "-n", "200", "--name-only", "--format=%x01%h%x02%an%x02%at%x02%s", "--", path], { cwd, on }),
          exec("git", ["--no-optional-locks", "status", "--porcelain", "--", path], { cwd, on }),
          exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }),
        ]);
        if (this.path !== path) return;
        if (top.code) throw new Error("Este archivo no está en un repositorio de Git");
        this.commits = log.stdout.split("\x01").slice(1).map(entry => {
          const [head, ...names] = entry.split("\n").filter(Boolean), [hash, author, at, subject] = head.split("\x02");
          return { hash, author, at: Number(at), subject, file: names[0] ? `${top.stdout.trim()}/${names[0]}` : path };
        });
        this.changed = /^(?!\?\?)\S| \S/.test(status.stdout.slice(0, 2)) && !status.stdout.startsWith("??");
        this.error = null;
      } catch (error) { if (this.path === path) { this.commits = []; this.error = String(error?.message ?? error); } }
      cx.notify();
    });
  }

  render(cx) {
    const t = theme(), path = shared("vscode.timeline") ?? null;
    if (path !== this.path && !checking()) { this.path = path; this.commits = null; this.changed = false; if (path) this.load(cx); }
    const row = (id, title, detail, file, tip) => h_flex().id(id).h(26).flex_none().px(8).gap(7).items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover)).tooltip(tip)
      .on_click(e => openFile(file, e.click_count > 1))
      .child(div().size(7).rounded(4).flex_none().border_1().border_color(t.accent)).child(div().flex_1().min_w(0).truncate().child(title)).child(div().flex_none().text_size(11).text_color(t.dim).child(detail));
    const close = () => { setShared("vscode.timeline", null); run("layout.hide", { id: "timeline" }); };
    return v_flex().size_full().min_h(0).overflow_hidden().text_size(12.8).text_color(t.foreground)
      .child(h_flex().h(32).flex_none().pl(14).pr(8).gap(8).items_center().text_size(12.5).child(div().flex_none().font_medium().child("Línea de tiempo"))
        .child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(path?.split("/").pop() ?? ""))
        .child(div().id("timeline-close").size(20).flex().items_center().justify_center().rounded(4).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Cerrar").on_click(close).child(svg("mods/pane/close.svg").size(12))))
      .child(v_flex().id("timeline-list").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(6)
        .when(Boolean(this.changed), el => el.child(row("tl-head", "Cambios sin confirmar", "ahora", inCommit("HEAD", path), "Comparar con el último commit")))
        .children((this.commits ?? []).map(c => row(`tl-${c.hash}`, c.subject, `${c.author.split(" ")[0]}, ${ago(c.at)}`, inCommit(c.hash, c.file), `${c.hash} · ${c.author}\n${c.subject}`)))
        .when(!this.commits?.length && !this.changed, el => el.child(div().p(8).text_color(t.dim).child(this.error ?? (this.commits ? "Sin commits todavía" : "Leyendo el historial…")))));
  }
}
