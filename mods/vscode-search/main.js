import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { theme, shared, spaces, checking, props, openOverlay, closeOverlay, readTextFile, appHome } from "herdr";
import { openFile, group, focusedGroup } from "./open.js";
import { grep, MAX } from "./grep.js";
import { marker, expand } from "./expand.js";
import { replaceIn, undo } from "./replace.js";
import { seti } from "./seti.js";

const PAGE = 400;
const TOGGLES = [["matchCase", "Aa", "Distinguir mayúsculas"], ["word", "ab", "Palabra completa"], ["regex", ".*", "Expresión regular"]];

/** Folders left out when replacing, from vscode.local.json. A file that can't be read stops the search: replacing in them by accident is worse. */
async function protectedFolders() {
  const text = await readTextFile(`${appHome()}/vscode.local.json`);
  if (text === null) return [];
  let list;
  try { list = JSON.parse(text).protect ?? []; } catch { list = null; }
  if (!Array.isArray(list) || list.some(name => typeof name !== "string" || !name.trim())) throw new Error('vscode.local.json no es válido. Ejemplo: { "protect": ["carpeta"] }');
  return list;
}

/** The Search view: text in every file of the workspace that git doesn't ignore. */
export default class Search extends View {
  init(_props, cx) {
    if (props()?.confirm) { this.handle = cx.focus_handle(); this.handle.focus(); return; }
    if (!checking()) globalThis[Symbol.for("vscode.searchView")] = this;
    this.options = { matchCase: false, word: false, regex: false, filters: false, replace: false };
    try { Object.assign(this.options, JSON.parse(localStorage.getItem("options"))); } catch {}
    this.spare = true;
    this.spared = [];
    this.folded = new Set();
    this.shown = PAGE;
    this.result = null;
    this.asked = 0;
    const field = (placeholder) => {
      const input = InputState.new({ placeholder });
      input.on("change", (_e, cx) => this.later(cx));
      input.on("submit", (_e, cx) => this.start(cx));
      input.on("focus", (_e, cx) => { this.typing = input; cx.notify(); });
      input.on("blur", (_e, cx) => { if (this.typing === input) this.typing = null; cx.notify(); });
      return input;
    };
    this.text = field("Buscar");
    this.replacement = InputState.new({ placeholder: "Reemplazar" });
    this.replacement.on("change", (_e, cx) => cx.notify());
    this.replacement.on("submit", () => this.askAll());
    this.replacement.on("focus", (_e, cx) => { this.typing = this.replacement; cx.notify(); });
    this.replacement.on("blur", (_e, cx) => { if (this.typing === this.replacement) this.typing = null; cx.notify(); });
    this.include = field("p. ej. *.ts, src/api");
    this.exclude = field("p. ej. *.spec.ts, dist");
  }

  later(cx) {
    this.done = null;
    this.timer?.cancel();
    this.timer = cx.timer.after(300, cx => this.start(cx));
  }

  /** Runs the search; while one is running, only the latest text waits its turn. */
  start(cx) {
    this.timer?.cancel();
    const query = { text: this.text.value(), include: this.include.value(), exclude: this.exclude.value(), spare: this.options.replace && this.spare, ...this.options };
    this.asked++;
    if (query.text.length < 2) { this.result = null; this.error = null; cx.notify(); return; }
    this.next = query;
    if (this.running) return;
    this.running = true;
    cx.notify();
    cx.spawn(async cx => {
      while (this.next) {
        const now = this.next, turn = this.asked;
        this.next = null;
        let result = null, error = null;
        try {
          if (now.replace) this.spared = await protectedFolders();
          result = await grep(now.spare ? { ...now, exclude: [now.exclude, ...this.spared].join(", ") } : now);
        } catch (e) { error = String(e?.message ?? e); }
        if (turn !== this.asked) continue;
        this.result = result;
        this.error = error;
        this.marker = marker(now);
        this.query = now;
        this.folded.clear();
        this.shown = PAGE;
      }
      this.running = false;
      cx.notify();
    });
  }

  toggle(name, cx) {
    this.options[name] = !this.options[name];
    localStorage.setItem("options", JSON.stringify(this.options));
    if (name !== "filters") this.start(cx); else cx.notify();
  }

  /** The line's first match as { at, length }, or null. */
  match(text) {
    if (!this.marker) return null;
    this.marker.lastIndex = 0;
    const m = this.marker.exec(text);
    return m?.[0] ? { at: m.index, length: m[0].length, match: m } : null;
  }

  /** Whether the results on screen are for what's typed, so they can be replaced. */
  ready() {
    const q = this.query;
    return Boolean(this.result?.count && this.marker && !this.running && !this.replacing && q && q.spare === (this.options.replace && this.spare) && q.text === this.text.value() && q.include === this.include.value() && q.exclude === this.exclude.value()
      && !spaces().find(s => s.active)?.machine);
  }

  drop(file, hit, cx) {
    if (hit) file.hits = file.hits.filter(h => h !== hit);
    if (!hit || !file.hits.length) this.result.files = this.result.files.filter(f => f !== file);
    this.result.count = this.result.files.reduce((n, f) => n + f.hits.length, 0);
    cx.notify();
  }

  /** Asks before replacing everything listed. */
  askAll() {
    if (!this.ready() || this.result.limited) return;
    openOverlay({ mod: "vscode-search", kind: "dialog", width: 460, height: 190, props: { confirm: true } });
  }

  replace(files, cx) {
    if (!this.ready()) return;
    this.replacing = true;
    this.done = null;
    const template = this.replacement.value(), { regex } = this.query, pattern = this.marker;
    cx.notify();
    cx.spawn(async cx => {
      const r = await replaceIn(files, pattern, template, regex);
      this.replacing = false;
      this.done = { text: `${r.count} ${r.count === 1 ? "reemplazo" : "reemplazos"} en ${r.changed.length} ${r.changed.length === 1 ? "archivo" : "archivos"}`, changed: r.changed, skipped: r.skipped };
      this.start(cx);
      cx.notify();
    });
  }

  undo(cx) {
    const last = this.done;
    if (!last?.changed.length || this.replacing) return;
    this.replacing = true;
    cx.spawn(async cx => {
      const r = await undo(last.changed);
      this.replacing = false;
      this.done = { text: `${r.count} ${r.count === 1 ? "archivo restaurado" : "archivos restaurados"}`, changed: [], skipped: r.skipped };
      this.start(cx);
      cx.notify();
    });
  }

  renderConfirm(t) {
    const view = globalThis[Symbol.for("vscode.searchView")], { overlay } = props(), files = view?.result?.files ?? [], to = view?.replacement.value() ?? "";
    const close = () => closeOverlay(overlay), go = cx => { close(); view?.replace(files, cx); };
    const button = (id, label, main, action) => h_flex().id(id).h(28).px(12).items_center().rounded(5).text_size(12.5).cursor_pointer().bg(main ? t.solid : t.raised).text_color(main ? t.solid_foreground : t.foreground)
      .hover(s => s.opacity(0.88)).on_click((_e, cx) => action(cx)).child(label);
    return v_flex().id("confirm-replace").track_focus(this.handle).size_full().p(18).gap(8).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => { if (e.key === "enter") go(cx); else if (e.key === "escape") close(); else return; cx.stop_propagation(); })
      .child(div().text_size(14.5).font_semibold().text_color(t.foreground).child(`¿Reemplazar en ${view?.result?.count ?? 0} líneas de ${files.length} archivos?`))
      .child(div().truncate().child(`"${view?.query?.text ?? ""}" → ${to ? `"${to}"` : "nada (borra el texto)"}`))
      .child(div().flex_1().child(`En: ${[...new Set(files.map(f => f.path.includes("/") ? f.path.split("/")[0] : "."))].slice(0, 6).join(", ")}. Se guardan al momento; después puedes deshacerlo.`))
      .child(h_flex().justify_end().gap(8).child(button("cancel", "Cancelar", false, close)).child(button("replace", "Reemplazar", true, go)));
  }

  /** A small icon button inside a row. */
  mini(t, id, label, tip, action) {
    return div().id(id).size(19).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.foreground)).tooltip(tip).accessibility_label(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(label);
  }

  line(t, file, hit) {
    const path = `${file.root}/${file.path}`, m = this.match(hit.text);
    // Start a little before the match so it's in view in a narrow panel.
    const lead = hit.text.length - hit.text.trimStart().length, from = m ? Math.max(Math.min(lead, m.at), m.at - 24) : lead;
    const piece = (text) => div().flex_none().child(text);
    const replacing = this.options.replace && m, to = replacing ? expand(this.replacement.value(), m.match, this.query?.regex).replace(/\n/g, "↵") : "";
    return h_flex().id(`hit-${file.path}:${hit.line}`).h(23).flex_none().pl(28).pr(6).items_center().overflow_hidden().rounded(5).cursor_pointer().text_size(12.5).text_color(t.muted)
      .relative().hover(s => s.bg(t.hover)).tooltip(`${file.path}:${hit.line}`)
      .on_click(e => openFile(path, e.click_count > 1, hit.line, m && { at: m.at, length: m.length }))
      .when(from > lead, el => el.child(piece("…")))
      .children(m ? [piece(hit.text.slice(from, m.at)), piece(hit.text.slice(m.at, m.at + m.length)).when(!replacing, el => el.bg(t.accent + "55").text_color(t.foreground)).when(Boolean(replacing), el => el.bg(t.ansi1 + "33").text_color(t.foreground).line_through()),
        ...(to ? [piece(to).bg(t.ansi2 + "44").text_color(t.foreground)] : []), piece(hit.text.slice(m.at + m.length, m.at + m.length + 200))]
        : [piece(hit.text.slice(from, from + 250))])
      .when(this.options.replace, el => el.child(div().absolute().right(2).top(2).rounded(4).bg(t.chrome).child(this.mini(t, `skip-${file.path}:${hit.line}`, svg("mods/pane/close.svg").size(11), "Descartar esta línea", cx => this.drop(file, hit, cx)))));
  }

  header(t, file) {
    const at = file.path.lastIndexOf("/") + 1, name = file.path.slice(at), { icon, color } = seti(name), folded = this.folded.has(file.path);
    return h_flex().id(`found-${file.path}`).h(26).flex_none().px(4).gap(5).items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover)).tooltip(file.path)
      .when(group(focusedGroup(spaces().find(s => s.active)?.id)).active === `${file.root}/${file.path}`, el => el.bg(t.selected))
      .on_click((_e, cx) => { if (folded) this.folded.delete(file.path); else this.folded.add(file.path); cx.notify(); })
      .child(svg(`mods/workspace-chrome/chevron-${folded ? "right" : "down"}.svg`).size(12).flex_none().text_color(t.dim))
      .child(svg(icon).size(19).flex_none().text_color(color))
      .child(div().flex_none().max_w(230).truncate().text_color(t.foreground).child(name))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(file.path.slice(0, Math.max(0, at - 1))))
      .when(this.options.replace, el => el
        .child(this.mini(t, `replace-${file.path}`, svg("mods/workspace-chrome/check.svg").size(12), "Reemplazar en este archivo", cx => this.replace([file], cx)))
        .child(this.mini(t, `skip-${file.path}`, svg("mods/pane/close.svg").size(11), "Descartar este archivo", cx => this.drop(file, null, cx))))
      .child(div().flex_none().min_w(18).h(16).px(5).flex().items_center().justify_center().rounded(8).bg(t.raised).text_size(10.5).text_color(t.foreground).child(String(file.hits.length)));
  }

  rows(t) {
    const out = [];
    let left = 0;
    for (const file of this.result?.files ?? []) {
      if (out.length >= this.shown) { left += file.hits.length; continue; }
      out.push(this.header(t, file));
      if (this.folded.has(file.path)) continue;
      const room = this.shown - out.length;
      for (const hit of file.hits.slice(0, room)) out.push(this.line(t, file, hit));
      left += Math.max(0, file.hits.length - room);
    }
    if (left) out.push(h_flex().id("more-hits").h(30).flex_none().px(10).items_center().rounded(5).cursor_pointer().text_color(t.accent).hover(s => s.bg(t.hover))
      .on_click((_e, cx) => { this.shown += PAGE; cx.notify(); }).child(`Mostrar más (quedan ${left})`));
    return out;
  }

  field(t, input, tail) {
    return h_flex().h(28).flex_none().pl(8).pr(3).gap(2).items_center().rounded(4).bg(t.input).border_1().border_color(this.typing === input ? t.accent : t.border)
      .child(Input.new(input).flex_1().min_w(0).h_full().text_size(12.8).text_color(t.foreground)).children(tail ?? []);
  }

  render(cx) {
    const t = theme(), ask = shared("vscode.search");
    if (props()?.confirm) return this.renderConfirm(t);
    // Ctrl+Shift+F: take the keyboard, with the editor's selection as the text to look for.
    if (!checking() && ask?.at && ask.at !== this.ask) {
      this.ask = ask.at;
      if (Date.now() - ask.at < 3000) cx.timer.after(20, cx => {
        if (ask.text && ask.text !== this.text.value()) { this.text.set_value(ask.text); this.start(cx); }
        if (ask.replace && !this.options.replace) { this.options.replace = true; this.start(cx); }
        this.text.focus();
        this.text.select_all?.();
      });
    }
    const toggle = ([name, label, tip]) => div().id(`search-${name}`).w(23).h(21).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_size(11.5)
      .text_color(this.options[name] ? t.foreground : t.dim).when(this.options[name], el => el.bg(t.accent + "44")).when(name === "word", el => el.underline())
      .hover(s => s.text_color(t.foreground)).tooltip(tip).accessibility_label(tip).on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => this.toggle(name, cx)).child(label);
    const r = this.result, can = this.ready() && !r.limited, done = this.done, label = text => div().text_size(11).text_color(t.dim).child(text);
    const summary = this.error ?? (r ? r.count ? `${r.limited ? "Más de " : ""}${r.count} resultados en ${r.files.length} archivos${r.limited ? `: hasta ${MAX} por repositorio` : ""}` : "Sin resultados" : this.running ? "Buscando…" : "");
    return v_flex().size_full().min_h(0).overflow_hidden().text_size(13).text_color(t.foreground)
      .child(h_flex().h(32).flex_none().px(14).gap(8).items_center().text_size(12.5).font_medium().child(div().flex_1().child("Buscar"))
        .when(Boolean(this.running), el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).text_color(t.working).spin(900)))
        .child(div().id("search-filters").px(5).rounded(4).cursor_pointer().text_color(this.options.filters ? t.foreground : t.dim).hover(s => s.bg(t.hover)).tooltip("Archivos que incluir y excluir").on_click((_e, cx) => this.toggle("filters", cx)).child("•••")))
      .child(v_flex().flex_none().px(10).pb(8).gap(5)
        .child(h_flex().gap(4).items_center()
          .child(div().id("toggle-replace").w(16).h(28).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Mostrar u ocultar reemplazar")
            .on_click((_e, cx) => this.toggle("replace", cx)).child(svg(`mods/workspace-chrome/chevron-${this.options.replace ? "down" : "right"}.svg`).size(12)))
          .child(div().flex_1().min_w(0).child(this.field(t, this.text, TOGGLES.map(toggle)))))
        .when(this.options.replace, el => el.child(h_flex().gap(4).pl(20).items_center()
          .child(div().flex_1().min_w(0).child(this.field(t, this.replacement)))
          .child(div().id("replace-all").h(28).px(9).flex_none().flex().items_center().rounded(4).text_size(12).bg(can ? t.solid : t.raised).text_color(can ? t.solid_foreground : t.dim).when(can, el => el.cursor_pointer())
            .tooltip(r?.limited ? "Demasiados resultados: acota antes la búsqueda" : "Reemplazar en todos los archivos de la lista").on_click(() => this.askAll()).child(this.replacing ? "Reemplazando…" : "Reemplazar todo"))))
        .when(this.options.replace && this.spared.length > 0, el => el.child(h_flex().id("spare-front").pl(20).gap(6).items_center().cursor_pointer().text_size(12).text_color(this.spare ? t.muted : t.blocked)
          .tooltip("Clic para cambiarlo. Al reiniciar Herdr se vuelve a excluir.").on_click((_e, cx) => { this.spare = !this.spare; this.start(cx); })
          .child(svg(`mods/workspace-chrome/${this.spare ? "circle-check" : "square"}.svg`).size(13).flex_none()).child(`${this.spare ? "Sin incluir" : "Incluye"} ${this.spared.join(", ")}`)))
        .when(this.options.filters, el => el.child(label("archivos que incluir")).child(this.field(t, this.include)).child(label("archivos que excluir")).child(this.field(t, this.exclude)))
        .when(Boolean(summary), el => el.child(div().text_size(12).text_color(this.error ? t.blocked : t.muted).child(summary)))
        .when(Boolean(done), el => el.child(h_flex().gap(8).text_size(12).text_color(t.ansi2).child(div().child(done.text))
            .when(done.changed.length > 0, el => el.child(div().id("undo-replace").cursor_pointer().text_color(t.accent).hover(s => s.underline()).on_click((_e, cx) => this.undo(cx)).child("Deshacer"))))
          .when(done.skipped.length > 0, el => el.child(div().id("skipped").text_size(11.5).text_color(t.blocked).tooltip(done.skipped.slice(0, 15).map(s => `${s.path}: ${s.why}`).join("\n")).child(`${done.skipped.length} sin tocar: ${done.skipped[0].path.split("/").pop()} (${done.skipped[0].why})`)))))
      .child(v_flex().id("search-results").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(6).children(this.rows(t)));
  }
}
