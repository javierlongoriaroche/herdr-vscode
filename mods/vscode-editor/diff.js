import { div } from "gpui-kit";
import { h_flex, v_virtual_list, VirtualListScrollHandle } from "gpui-base";
import { exec, settings } from "herdr";
import { describe, fileKey } from "./open.js";

const OPTIONS = ["--no-color", "--no-ext-diff", "--no-textconv", "-U1000000"];

// A deleted file's folder may be gone too: start from the nearest one left.
const GIT = 'd=$1; shift; while [ ! -d "$d" ]; do d=$(dirname -- "$d"); done; cd -- "$d" && exec git "$@"';

/** Pairs a whole-file unified diff into rows with the old line on the left and the new one on the right. */
export function pair(text) {
  const rows = [];
  let old = 1, next = 1, removed = [], added = [];
  const flush = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) rows.push({ left: removed[i], right: added[i], changed: true });
    removed = []; added = [];
  };
  const lines = text.split("\n"), first = lines.findIndex(l => l.startsWith("@@"));
  if (first < 0) return rows;
  for (const line of lines.slice(first, lines.at(-1) === "" ? -1 : undefined)) {
    const at = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line), body = line.slice(1).replace(/\r$/, "").replace(/\t/g, "    ");
    if (at) { flush(); old = Number(at[1]); next = Number(at[2]); }
    else if (line[0] === "-") { if (added.length) flush(); removed.push([old++, body]); }
    else if (line[0] === "+") added.push([next++, body]);
    else if (line[0] === " ") { flush(); rows.push({ left: [old++, body], right: [next++, body] }); }
  }
  flush();
  return rows;
}

/** A read-only comparison, side by side. */
export class Diff {
  constructor(id, path, on, cx) {
    this.space = id;
    this.what = describe(path);
    this.file = path;
    this.on = on;
    this.key = fileKey(path, on);
    this.rows = [];
    this.shift = 0;
    cx.spawn(async cx => { await cx.sleep(1); this.scroll = VirtualListScrollHandle.new(); await this.sync(cx); cx.notify(); });
  }

  get dirty() { return false; }
  keepDraft() {}
  release() {}

  async sync(cx) {
    if (this.busy || (this.what.kind === "commit" && this.what.hash !== "HEAD" && this.text !== undefined)) return;
    this.busy = true;
    const { kind, left, file, hash } = this.what, folder = file.slice(0, file.lastIndexOf("/")) || "/";
    const args = kind === "diff" ? ["diff", "--no-index", ...OPTIONS, "--", left, file]
      : hash === "HEAD" ? ["--no-optional-locks", "diff", ...OPTIONS, "HEAD", "--", file] : ["show", "--format=", ...OPTIONS, hash, "--", file];
    try {
      const r = await exec("sh", ["-c", GIT, "git", folder, ...args], { on: this.on });
      if (r.code > 1 || (r.code && kind !== "diff")) throw new Error(r.stderr.trim());
      if (r.stdout === this.text) return;
      const first = this.text === undefined;
      this.text = r.stdout;
      this.rows = pair(r.stdout);
      this.error = this.rows.length ? null : /^Binary files/m.test(r.stdout) ? "Los archivos son binarios y son distintos." : "No hay diferencias.";
      const at = this.rows.findIndex(x => x.changed);
      if (first && at > 6) cx.timer.after(60, () => this.scroll.scroll_to_item(at));
      cx.notify();
    } catch (error) { this.error = `No se puede comparar: ${error?.message ?? error}`; cx.notify(); } finally { this.busy = false; }
  }

  view(t) {
    if (!this.rows.length || !this.scroll) return div().p(20).text_size(13).text_color(t.dim).child(this.error ?? "Comparando…");
    const size = settings().font_size, height = Math.ceil(size * 1.6), digits = String(this.rows.length).length;
    const half = (cell, color, edge) => h_flex().flex_1().min_w(0).w("50%").h(height).overflow_hidden().when(edge, el => el.border_l(1).border_color(t.border))
      .bg(color ? color + "26" : cell ? t.background : t.canvas)
      .child(div().w(digits * size * 0.64 + 22).flex_none().pr(12).text_right().text_color(color ?? t.dim).child(cell ? String(cell[0]) : ""))
      .child(div().flex_1().min_w(0).overflow_hidden().whitespace_nowrap().text_color(t.foreground).child(cell ? cell[1].slice(this.shift) || " " : " "));
    return div().flex_1().min_h(0).font_family(settings().font_family ?? "JetBrains Mono").text_size(size)
      .on_scroll_wheel((e, cx) => {
        const by = e.modifiers?.shift ? e.delta.y || e.delta.x : Math.abs(e.delta.x) > Math.abs(e.delta.y) ? e.delta.x : 0;
        if (!by) return;
        this.shift = Math.max(0, Math.min(400, this.shift - Math.sign(by) * Math.max(1, Math.round(Math.abs(by) / 8))));
        cx.notify();
      })
      .child(v_virtual_list(`diff-${this.key}`, this.rows.length, height, i => String(i), range => this.rows.slice(range.start, range.end).map(row =>
        h_flex().w_full().h(height).child(half(row.left, row.changed && row.left ? t.ansi1 : null, false)).child(half(row.right, row.changed && row.right ? t.ansi2 : null, true)))).track_scroll(this.scroll).size_full());
  }
}
