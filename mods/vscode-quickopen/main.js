import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, home, props, closeOverlay, theme, checking } from "herdr";
import { group, openFile, sideOf, describe } from "./open.js";
import { entry, parseQuery, search } from "./search.js";
import { seti } from "./seti.js";

// Lists the files git knows or would add, in the workspace's outermost repo and those directly inside it.
const LIST = `
top=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || top=$1
while [ "$(dirname "$top")" != "$HOME" ] && up=$(git -C "$(dirname "$top")" rev-parse --show-toplevel 2>/dev/null) && [ "$up" != "$HOME" ]; do top=$up; done
printf '//%s\\n' "$top"
for repo in "$top" "$top"/*/; do
  repo=\${repo%/}
  [ -e "$repo/.git" ] || continue
  printf '//%s\\n' "$repo"
  git -C "$repo" -c core.quotePath=false ls-files -co --exclude-standard
done`;

/** Reads the listing into files with paths relative to the workspace. */
function parse(text) {
  const files = [];
  let root = null, prefix = "";
  for (const line of text.split("\n")) {
    if (line.startsWith("//")) {
      const repo = line.slice(2);
      root ??= repo;
      prefix = repo === root ? "" : `${repo.slice(root.length + 1)}/`;
    } else if (line && !line.endsWith("/")) files.push(entry(root, prefix + line));
  }
  return { root, files };
}

export default class QuickOpen extends View {
  init(_props, cx) {
    this.at = 0;
    this.files = null;
    this.scroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Buscar archivos por nombre (añade :línea para ir a ella)" });
    this.input.on("change", (_e, cx) => { this.at = 0; this.find(); this.scroll.scroll_to_item(0); cx.notify(); });
    this.input.on("submit", () => this.pick(this.found[this.at]));
    this.found = [];
    if (checking()) return;
    this.input.focus();
    const space = spaces().find(s => s.active), f = focused(), all = panes();
    const tabs = new Set((space?.tabs ?? []).map(x => x.id)), last = globalThis[Symbol.for("vscode.anchor")]?.get(space?.id);
    const cwd = (all.find(p => p.pane === f?.pane && p.cwd) ?? all.find(p => p.pane === last && p.cwd) ?? all.find(p => tabs.has(p.tab) && p.cwd))?.cwd || space?.folder || home();
    this.open = space ? [...new Set([...group(space.id).files, ...group(sideOf(space.id)).files])].filter(f => describe(f).kind === "file") : [];
    cx.spawn(async cx => {
      try {
        const r = await exec("sh", ["-c", LIST, "files", cwd], { on: space?.machine ?? null });
        const { root, files } = parse(r.stdout);
        this.files = files;
        this.root = root;
        if (!files.length) this.note = "Aquí no hay ningún repositorio de Git";
      } catch (error) { this.files = []; this.note = `No se han podido leer los archivos: ${error}`; }
      this.find();
      cx.notify();
    });
  }

  recent() { try { return JSON.parse(localStorage.getItem("recent")) ?? []; } catch { return []; } }

  /** Matches for what's typed, or the open and recent files when nothing is. */
  find() {
    const { words, line } = parseQuery(this.input.value());
    this.line = line;
    if (words.length) { this.found = search(this.files ?? [], words); return; }
    const known = new Map((this.files ?? []).map(f => [`${f.root}/${f.path}`, f]));
    this.found = [...new Set([...this.recent(), ...this.open])].map(path => known.get(path)).filter(Boolean).slice(0, 30);
  }

  pick(file) {
    if (!file) return;
    const path = `${file.root}/${file.path}`;
    localStorage.setItem("recent", JSON.stringify([path, ...this.recent().filter(p => p !== path)].slice(0, 50)));
    closeOverlay(props().overlay);
    openFile(path, true, this.line);
  }

  render() {
    const t = theme(), list = this.found, typed = Boolean(this.input.value().trim());
    const move = by => { if (list.length) { this.at = (this.at + by + list.length) % list.length; this.scroll.scroll_to_item(this.at); } };
    const row = (file, i) => {
      const name = file.path.slice(file.at), { icon, color } = seti(name);
      return h_flex().id(`quick-${file.path}`).h(27).flex_none().px(8).gap(6).items_center().rounded(5).cursor_pointer()
        .when(i === this.at, el => el.bg(t.selected)).when(i !== this.at, el => el.hover(s => s.bg(t.hover))).on_click(() => this.pick(file))
        .child(svg(icon).size(19).flex_none().text_color(color))
        .child(div().flex_none().max_w(330).truncate().text_color(t.foreground).child(name))
        .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(i === this.at ? t.muted : t.dim).child(file.path.slice(0, Math.max(0, file.at - 1))))
        .when(!typed && i === 0, el => el.child(div().flex_none().text_size(11).text_color(t.dim).child("abiertos hace poco")));
    };
    return v_flex().id("quick-open").size_full().min_h(0).p(7).gap(6).bg(t.popover).text_size(13)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else if (e.key === "down") move(1);
        else if (e.key === "up") move(-1);
        else if (e.key === "pagedown") move(Math.min(12, list.length - 1 - this.at));
        else if (e.key === "pageup") move(-Math.min(12, this.at));
        else return;
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().h(30).flex_none().px(9).items_center().rounded(4).border_1().border_color(t.accent).bg(t.input)
        .child(Input.new(this.input).flex_1().h_full().text_size(13).text_color(t.foreground)))
      .child(v_flex().id("quick-list").flex_1().min_h(0).overflow_y_scroll().track_scroll(this.scroll).children(list.map(row))
        .when(!list.length, el => el.child(div().p(8).text_color(t.dim).child(this.files === null ? "Leyendo los archivos…" : this.note ?? (typed ? "Ningún archivo coincide" : "Escribe para buscar")))));
  }
}
