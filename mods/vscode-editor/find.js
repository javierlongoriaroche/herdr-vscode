import { div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { marker, expand } from "./expand.js";

const MOST = 20000;
const TOGGLES = [["matchCase", "Aa", "Distinguir mayúsculas"], ["word", "ab", "Palabra completa"], ["regex", ".*", "Expresión regular"]];

/** Where each match is in a text: [{ at, length, match }]. */
export function matchesIn(text, query) {
  const pattern = query.text ? marker(query) : null, out = [];
  if (!pattern) return out;
  for (const match of text.matchAll(pattern)) {
    if (match[0]) out.push({ at: match.index, length: match[0].length, match });
    if (out.length >= MOST) break;
  }
  return out;
}

/** Puts every match's replacement in a text. */
export function replaceAll(text, matches, template, regex) {
  let out = "", from = 0;
  for (const { at, length, match } of matches) { out += text.slice(from, at) + expand(template, match, regex); from = at + length; }
  return out + text.slice(from);
}

/** The offset of "line" or "line:column", both from 1, in a text; null when it isn't one. */
export function placeOf(text, typed) {
  const m = /^\s*:?(\d+)(?:[:,](\d+))?\s*$/.exec(typed);
  if (!m) return null;
  const lines = text.split("\n"), line = Math.max(1, Math.min(Number(m[1]), lines.length));
  const before = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
  return before + Math.min(Math.max(0, Number(m[2] ?? 1) - 1), lines[line - 1].length);
}

/** The bar over an editor: find, replace or go to a line. */
export class Finder {
  constructor(view) { this.view = view; this.options = { matchCase: false, word: false, regex: false }; }

  get doc() { return this.id ? this.view.doc(this.id) : null; }

  input(placeholder, submit) {
    const input = InputState.new({ placeholder });
    input.on("change", (_e, cx) => { if (input === this.text && this.mode !== "line") this.show(this.from); cx.notify(); });
    input.on("submit", (e, cx) => { submit(e); cx.notify(); });
    input.on("focus", (_e, cx) => { this.typing = input; cx.notify(); });
    input.on("blur", (_e, cx) => { if (this.typing === input) this.typing = null; cx.notify(); });
    return input;
  }

  open(mode, id, cx) {
    const doc = this.view.doc(id);
    if (!doc?.code) return;
    const { start, end } = doc.code.selected_range(), picked = doc.code.value().slice(start, end);
    const old = this.id && this.mode !== "line" && mode !== "line" ? this.text.value() : this.last ?? "";
    this.id = id;
    this.mode = mode;
    this.from = start;
    this.text = this.input(mode === "line" ? "Ir a línea, o línea:columna" : "Buscar", e => mode === "line" ? this.jump() : this.go(e?.shift ? -1 : 1));
    this.to ??= this.input("Reemplazar", () => this.one());
    if (mode !== "line") {
      this.text.set_value(picked && !picked.includes("\n") && picked.length < 200 ? picked : old);
      this.text.set_selected_range({ start: 0, end: this.text.value().length });
    }
    cx.timer.after(20, () => this.text.focus());
  }

  close() {
    if (this.mode !== "line") this.last = this.text?.value();
    const doc = this.doc;
    this.id = null;
    doc?.code?.focus();
  }

  query() { return { text: this.text.value(), ...this.options }; }

  matches() {
    const text = this.doc?.code?.value() ?? "", key = JSON.stringify(this.query());
    if (text !== this.seen || key !== this.asked) { this.seen = text; this.asked = key; this.found = matchesIn(text, this.query()); }
    return this.found;
  }

  select(match) { if (match) this.doc?.code?.set_selected_range({ start: match.at, end: match.at + match.length }); }

  /** Selects the first match from an offset on, or from the start. */
  show(from) { const all = this.matches(); this.select(all.find(m => m.at >= from) ?? all[0]); }

  go(by) {
    if (!this.id || this.mode === "line") return;
    const all = this.matches(), { start, end } = this.doc?.code?.selected_range() ?? { start: 0, end: 0 };
    const next = by > 0 ? all.find(m => m.at >= (end > start ? end : start)) ?? all[0] : all.findLast(m => m.at < start) ?? all.at(-1);
    this.select(next);
    if (next) this.from = next.at;
  }

  current() {
    const { start, end } = this.doc?.code?.selected_range() ?? {};
    return this.matches().findIndex(m => m.at === start && m.at + m.length === end);
  }

  one() {
    const { doc } = this, i = this.current();
    if (!doc?.code || doc.readonly) return;
    if (i >= 0) { const m = this.matches()[i], text = expand(this.to.value(), m.match, this.options.regex); doc.code.replace(text); this.show(m.at + text.length); } else this.go(1);
  }

  /** Replaces every match as a single change, so one undo brings them back. */
  all() {
    const { doc } = this, found = this.matches();
    if (!doc?.code || doc.readonly || !found.length) return;
    const text = doc.code.value(), at = doc.code.selected_range().start;
    doc.code.set_selected_range({ start: 0, end: text.length });
    doc.code.replace(replaceAll(text, found, this.to.value(), this.options.regex));
    const end = Math.min(at, doc.code.value().length);
    doc.code.set_selected_range({ start: end, end });
  }

  jump() {
    const { doc } = this, at = doc?.code ? placeOf(doc.code.value(), this.text.value()) : null;
    if (at === null) return;
    doc.code.set_selected_range({ start: at, end: at });
    this.close();
  }

  /** The line a match starts on. The editor hides its selection while the bar has the keyboard, so the bar says it. */
  lineOf(match) {
    return this.doc.code.value().slice(0, match.at).split("\n").length;
  }

  /** Draws the bar. In a narrow editor the counter and buttons drop to a second line. */
  render(t) {
    const line = this.mode === "line", bad = !line && this.text.value() && !marker(this.query()), all = line || bad ? [] : this.matches(), i = line ? -1 : this.current();
    const small = (id, label, tip, on, action) => div().id(`find-${id}`).min_w(22).h(22).px(3).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_size(11.5)
      .text_color(on ? t.foreground : t.muted).when(on, el => el.bg(t.accent + "44")).hover(s => s.bg(t.hover)).tooltip(tip).accessibility_label(tip).on_click((_e, cx) => { action(cx); cx.notify(); }).child(label);
    const field = (input, ...tail) => h_flex().w(line ? 220 : 270).min_w(120).flex_initial().h(27).pl(7).pr(3).gap(2).items_center().rounded(4).bg(t.input).border_1().border_color(this.typing === input ? t.accent : t.border)
      .child(Input.new(input).flex_1().min_w(0).h_full().text_size(12.8).text_color(t.foreground)).children(tail);
    const count = bad ? "Regex no válida" : !this.text.value() ? "" : all.length ? `${i >= 0 ? i + 1 : "?"} de ${all.length >= MOST ? `${MOST}+` : all.length}${i >= 0 ? ` · línea ${this.lineOf(all[i])}` : ""}` : "Sin resultados";
    const bar = v_flex().id("find-bar").min_w(0).max_w_full().p(6).gap(5).rounded(6).bg(t.popover).border_1().border_color(t.border).text_size(12.5).on_mouse_down("left", (_e, cx) => cx.stop_propagation())
      .on_key_down((e, cx) => {
        if (e.key !== "escape") return;
        this.close();
        cx.stop_propagation();
        cx.notify();
      })
      .child(h_flex().flex_wrap().gap(4).items_center()
        .child(field(this.text, ...(line ? [] : TOGGLES.map(([name, label, tip]) => small(name, label, tip, this.options[name], () => { this.options[name] = !this.options[name]; this.show(this.from); })))))
        .when(!line, el => el.child(div().w(150).flex_none().text_color(bad || (this.text.value() && !all.length) ? t.blocked : t.muted).child(count))
          .child(small("previous", "↑", "Anterior (Mayús+F3)", false, () => this.go(-1))).child(small("next", "↓", "Siguiente (F3)", false, () => this.go(1)))
          .child(small("replace", svg("mods/workspace-chrome/chevron-down.svg").size(12), "Mostrar u ocultar reemplazar", this.mode === "replace", () => { this.mode = this.mode === "replace" ? "find" : "replace"; })))
        .child(small("close", svg("mods/pane/close.svg").size(11), "Cerrar (Esc)", false, () => this.close())))
      .when(this.mode === "replace", el => el.child(h_flex().flex_wrap().gap(4).items_center().child(field(this.to))
        .child(small("one", "Reemplazar", "Reemplazar esta coincidencia", false, () => this.one())).child(small("all", "Todas", "Reemplazar todas en este archivo", false, () => this.all()))));
    return h_flex().flex_none().pl(8).pr(14).pb(4).justify_end().child(bar);
  }
}
