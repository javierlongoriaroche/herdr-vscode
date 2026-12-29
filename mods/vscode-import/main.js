import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, exec, home, run, appHome, props, closeOverlay, theme, checking } from "herdr";

const isPath = (text) => /^[~/]/.test(text);
const plain = (text) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Reads the workspaces of this computer, or the one at a typed path. */
async function read(path) {
  const result = await exec("node", [`${appHome()}/mods/vscode-import/list.cjs`, ...(path ? [path] : [])], { timeout: 20000 });
  if (result.code !== 0) throw new Error(result.stderr.trim().split("\n").pop() || "Node.js no ha respondido");
  return JSON.parse(result.stdout);
}

/** The space already made from an entry, if there is one. */
const madeFrom = (entry) => spaces().find(s => !s.machine && s.name === entry.name && s.folder === entry.folders[0]?.path);

/** Lists what VS Code has opened, and makes a space from it with one tab for each folder. */
export default class Import extends View {
  init(_props, cx) {
    this.at = 0;
    this.all = null;
    this.found = [];
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Buscar un workspace o carpeta, o escribir su ruta" });
    this.input.on("change", (_e, cx) => this.change(cx));
    this.input.on("submit", (_e, cx) => this.pick(this.found[this.at], true, cx));
    if (checking()) return;
    this.input.focus();
    cx.spawn(async cx => {
      try { this.all = await read(); } catch (error) { this.all = []; this.note = `No se han podido leer los workspaces: ${error?.message ?? error}`; }
      if (!isPath(this.input.value().trim())) this.filter();
      cx.notify();
    });
  }

  filter() {
    const words = plain(this.input.value()).split(/\s+/).filter(Boolean);
    this.found = (this.all ?? []).filter(e => { const text = plain([e.name, e.source, ...e.folders.map(f => f.name)].join(" ")); return words.every(w => text.includes(w)); });
  }

  change(cx) {
    const text = this.input.value().trim();
    this.at = 0;
    this.timer?.cancel();
    this.scroll.scroll_to_item(0);
    if (isPath(text)) {
      this.found = [];
      this.timer = cx.timer.after(200, cx => cx.spawn(async cx => {
        const found = await read(text).catch(() => []);
        if (this.input.value().trim() !== text) return;
        this.found = found;
        cx.notify();
      }));
    } else this.filter();
    cx.notify();
  }

  /** Goes to the entry's space, making it first when there is none. The window stays open until the tabs are asked for. */
  pick(entry, show, cx) {
    if (!entry?.folders.length || this.making) return;
    const made = madeFrom(entry);
    if (made) {
      if (show) { run("space.select", { id: made.id }); closeOverlay(props().overlay); }
      return;
    }
    const before = new Set(spaces().map(s => s.id)), [first, ...rest] = entry.folders;
    this.making = entry.source;
    this.failed = null;
    run("space.new", { name: entry.name, folder: first.path, machine: "", focus: show, ...(rest.length ? { tab: first.name } : {}) });
    this.wait(entry, before, rest, show, 0, cx);
    cx.notify();
  }

  wait(entry, before, rest, show, tries, cx) {
    cx.timer.after(50, cx => {
      const space = spaces().find(s => !before.has(s.id) && s.name === entry.name);
      if (!space && tries < 100) { this.wait(entry, before, rest, show, tries + 1, cx); return; }
      this.making = null;
      if (space) for (const folder of rest) run("tab.new", { space: space.id, name: folder.name, folder: folder.path, focus: false });
      else this.failed = `Herdr no ha creado el espacio «${entry.name}»`;
      if (space && show) closeOverlay(props().overlay);
      else this.input.focus();
      cx.notify();
    });
  }

  render() {
    const t = theme(), list = this.found, typed = this.input.value().trim();
    const move = by => { if (list.length) { this.at = Math.max(0, Math.min(list.length - 1, this.at + by)); this.scroll.scroll_to_item(this.at); } };
    const short = path => path.startsWith(`${home()}/`) ? `~${path.slice(home().length)}` : path;
    const detail = entry => entry.kind === "folder" ? "Carpeta" : [`${entry.folders.length} ${entry.folders.length === 1 ? "carpeta" : "carpetas"}`, entry.missing && `${entry.missing} no ${entry.missing === 1 ? "encontrada" : "encontradas"}`].filter(Boolean).join(", ");
    const row = (entry, i) => {
      const made = madeFrom(entry), on = i === this.at, empty = !entry.folders.length;
      return h_flex().id(`import-${entry.source}`).h(44).flex_none().px(8).gap(9).items_center().rounded(5).cursor_pointer()
        .when(on, el => el.bg(t.selected)).when(!on, el => el.hover(s => s.bg(t.hover)))
        .tooltip(entry.folders.map(f => short(f.path)).join("\n") || "Sus carpetas ya no están en este ordenador").on_click((_e, cx) => this.pick(entry, true, cx))
        .child(svg(`mods/workspace-chrome/${entry.kind === "folder" ? "folder" : "layers"}.svg`).size(16).flex_none().text_color(empty ? t.dim : t.accent))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_color(empty ? t.dim : t.foreground).child(entry.name))
          .child(div().truncate().text_size(11.5).text_color(on ? t.muted : t.dim).child(short(entry.source))))
        .child(div().flex_none().text_size(11.5).text_color(entry.missing ? t.accent : on ? t.muted : t.dim).child(detail(entry)))
        .when(Boolean(made) || this.making === entry.source, el => el.child(div().flex_none().text_size(11.5).text_color(t.ansi2).child(made ? "Ya importado" : "Importando…")))
        .when(!made && !empty && this.making !== entry.source, el => el.child(div().id(`add-${entry.source}`).size(24).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Importar sin cerrar esta lista").accessibility_label("Importar sin cerrar esta lista")
          .on_click((_e, cx) => { cx.stop_propagation(); this.pick(entry, false, cx); }).child(svg("mods/workspace-chrome/plus.svg").size(14))));
    };
    return v_flex().id("import").size_full().min_h(0).p(7).gap(6).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "down") move(1);
        else if (e.key === "up") move(-1);
        else if (e.key === "pagedown") move(8);
        else if (e.key === "pageup") move(-8);
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(30).flex_none().px(9).items_center().rounded(4).border_1().border_color(t.accent).bg(t.input)
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .when(Boolean(this.failed), el => el.child(div().px(8).flex_none().text_color(t.blocked).child(this.failed)))
      .child(v_flex().id("import-list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).children(list.map(row))
        .when(!list.length, el => el.child(div().p(8).text_color(t.dim).child(isPath(typed) ? "Escribe la ruta de una carpeta o de un archivo .code-workspace" : this.all === null ? "Buscando workspaces…" : this.note ?? (typed ? "Ninguno coincide" : "No hay workspaces de VS Code en este ordenador. Puedes escribir la ruta de una carpeta.")))))
      .child(div().px(8).flex_none().text_size(11.5).text_color(t.dim).child("Intro importa y abre. Cada carpeta del workspace queda en una pestaña."));
  }
}
