import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, InputState, Input, Scrollbar } from "gpui-base";
import { spaces, panes, focused, exec, watchFolder, theme, window, props, shared, openOverlay, checking } from "herdr";
import { seti } from "./seti.js";
import { menu, perform, stageFile, unstageFile, discardFile } from "./ops.js";
import { openFile, inCommit, group, focusedGroup } from "./open.js";

/** Draws a file's Seti icon in its color. */
const fileIcon = (name) => {
  const { icon, color } = seti(name);
  return svg(icon).size(20).flex_none().text_color(color);
};

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

/** The focused terminal, or while a file has the focus, the last terminal used in this space. */
function anchor(space, pane) {
  const last = globalThis[Symbol.for("vscode.anchor")] ??= new Map(), all = panes();
  if (pane?.cwd) { last.set(space?.id, pane.pane); return pane; }
  const tabs = new Set((space?.tabs ?? []).map(x => x.id));
  return all.find(p => p.pane === last.get(space?.id) && p.cwd) ?? all.find(p => tabs.has(p.tab) && p.cwd) ?? pane;
}

function location() {
  const space = spaces().find((s) => s.active), f = focused();
  const picked = shared("vscode.checkout");
  if (picked?.path && picked.space === space?.id) return { cwd: picked.path, on: space.machine ?? null };
  const pane = anchor(space, f?.pane ? panes().find(p => p.pane === f.pane) : null);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on };
}
const key = () => JSON.stringify(location());
// Reads write nothing under .git (no index refresh or lock, no fsmonitor cookie):
// the folder watch would see it, and every refresh would start the next one.
const READ = ["--no-optional-locks", "-c", "core.fsmonitor=false", "-c", "diff.autoRefreshIndex=false"];

export default class Changes extends View {
  init(_props, cx) {
    this.files = []; this.message = ""; this.handle = cx.focus_handle();
    this.input = InputState.new({ placeholder: "Mensaje del commit" });
    this.input.on("change", (_e, cx) => {
      const hadMessage = Boolean(this.message.trim());
      this.message = this.input.value();
      if (hadMessage !== Boolean(this.message.trim())) cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
    this.refresh(cx);
    if (!checking()) globalThis[Symbol.for("vscode.changesView")] = this;
    cx.timer.every(500, cx => { if (this.asked) { this.asked = false; this.refresh(cx, true); } this.refreshIfDue(cx); });
  }

  /** Reads the changes again soon. */
  again() { this.asked = true; }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading || this.busy) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  // One visit to a folder: results from an earlier visit to the same folder are stale too.
  current(context) {
    return this.context === context && key() === context.key;
  }

  refresh(cx, force = false) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      this.context?.watch?.pending?.cancel();
      this.context = { key: next, on, dirtyAt: 0 }; this.root = null; this.files = [];
      this.message = ""; this.input.set_value(""); this.error = null; this.note = null; this.closed = false; this.limited = false;
      this.loading = false;
    }
    // A load left behind in another folder (a slow git, a read that never ends) must not hold this one.
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading || this.busy) return;
    if (force || (context.catchUp && !context.dirtyAt)) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: force || visiting || context.catchUp,
      allowInactive: force || visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on });
        if (!this.current(context)) return;
        if (top.code !== 0) { this.root = null; this.files = []; this.error = "No es un repositorio de Git"; return; }
        const root = top.stdout.trim(), git = (args) => exec("git", [...READ, ...args], { cwd: root, on });
        this.watch(root, context, cx);
        const scan = await repoStatus(root, on, request, cx, () => this.context === context);
        if (!scan || !this.current(context)) return;
        const { status, started, pollAt, watchAt } = scan;
        context.lastStatus = started;
        context.pollAt = pollAt;
        context.watchAt = watchAt;
        // A failed scan still answers the edit that asked for it: retrying at once would spin.
        if (context.dirtyAt <= started) context.dirtyAt = 0;
        if (scan.error) throw scan.error;
        if (status.code !== 0) throw new Error(status.stderr);
        if (request.urgent && request.after > started) context.catchUp = true;
        const entries = status.stdout.split("\0").filter(Boolean), shown = entries.slice(0, 1000);
        const tracked = shown.some(entry => !entry.startsWith("??"));
        const hasHead = tracked && (await git(["rev-parse", "--verify", "HEAD"])).code === 0;
        const stats = {};
        const results = !tracked ? [] : hasHead ? [await git(["diff", "HEAD", "--numstat", "-z", "--no-renames"])] : [await git(["diff", "--cached", "--numstat", "-z", "--no-renames"]), await git(["diff", "--numstat", "-z", "--no-renames"])];
        for (const result of results) {
          if (result.code !== 0) throw new Error(result.stderr);
          for (const entry of result.stdout.split("\0")) {
            const [a, d, ...parts] = entry.split("\t");
            if (!parts.length) continue;
            const path = parts.join("\t"), old = stats[path] ?? { add: 0, del: 0 };
            stats[path] = { add: old.add + (Number(a) || 0), del: old.del + (Number(d) || 0), binary: a === "-" };
          }
        }
        const files = [];
        for (const entry of shown) {
          const xy = entry.slice(0, 2), path = entry.slice(3), fresh = xy === "??";
          const conflict = xy.includes("U") || xy === "AA" || xy === "DD";
          const s = conflict ? "U" : xy.includes("D") ? "D" : fresh || xy.includes("A") ? "A" : "M";
          const stat = stats[path] ?? { add: 0, del: 0 };
          files.push({ path, status: s, fresh, staged: !conflict && !fresh && xy[0] !== " ", loose: conflict || xy[1] !== " ", ...stat });
        }
        if (!this.current(context)) return;
        this.root = root; this.on = on; this.hasHead = hasHead; this.files = files; this.limited = entries.length > 1000; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  /** Shows a file's changes side by side in the editor. A new one has nothing to compare with: it just opens. */
  pick(file, keep) {
    const path = `${this.root}/${file.path}`;
    if (file.path.endsWith("/")) return;
    openFile(file.fresh || (!this.hasHead && file.status === "A") ? path : inCommit("HEAD", path), keep);
  }

  /** Runs one of the source control menu's operations on this checkout. */
  git(label, work, cx) {
    if (!this.root) return;
    const at = { root: this.root, on: this.on ?? null }, view = globalThis[Symbol.for("vscode.editorView")];
    view?.queue(cx => { cx.spawn(cx => perform(cx, at, { label, quiet: true, run: cx => work(cx, at) })); });
    cx.notify();
  }

  /** Commits what's staged, or everything when nothing is. */
  commit(cx) {
    if (!this.message.trim() || !this.root || this.loading || shared("vscode.gitBusy") || this.context?.key !== key()) return;
    const at = { root: this.root, on: this.on ?? null }, item = menu(at, { remotes: [] }).find(x => x?.id === "m-commit").items[0];
    globalThis[Symbol.for("vscode.editorView")]?.queue(cx => { cx.spawn(cx => perform(cx, at, item)); });
  }

  /** Empties the message box once its commit is made. */
  clear(message) { if (this.message.trim() === message) { this.message = ""; this.input.set_value(""); } }

  render(cx) {
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme(), add = this.files.reduce((n, f) => n + f.add, 0), del = this.files.reduce((n, f) => n + f.del, 0);
    const busy = shared("vscode.gitBusy"), mine = busy && busy.root === this.root ? busy.label : null, enabled = Boolean(this.message.trim() && this.root && !busy);
    const ready = this.files.filter(f => f.staged), loose = this.files.filter(f => f.loose), groups = ready.length ? [["Almacenados provisionalmente", ready, true], ["Cambios", loose, false]].filter(([, list]) => list.length) : [[null, loose, false]];
    const act = (id, icon, label, action) => div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(4).text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.foreground)).tooltip(label).accessibility_label(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(svg(`mods/workspace-chrome/${icon}.svg`).size(12));
    const bare = props()?.bare === true, here = spaces().find(s => s.active)?.id, shown = here && group(focusedGroup(here)).active;
    return v_flex().id("changes").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape" && this.typing) { this.typing = false; this.handle.focus(); cx.stop_propagation(); cx.notify(); }
      })
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Cambios"))
        .child(div().px(5).py(1).rounded(4).border_1().border_color(t.border).text_size(10).text_color(t.muted).child(`${this.files.length} ${this.files.length === 1 ? "archivo" : "archivos"}`))
        .child(div().flex_1()).child(div().text_size(11).text_color(t.ansi2).child(`+${add}`)).child(div().text_size(11).text_color(t.ansi1).child(`−${del}`))
        .when(Boolean(this.root), el => el.child(div().id("git-more").size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.muted).cursor_pointer().hover(s => s.bg(t.raised).text_color(t.foreground)).tooltip("Más acciones de Git").accessibility_label("Más acciones de Git")
          .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "vscode-git", kind: "popup", frame: "none", at: "pointer", width: 564, height: 440, props: { menu: { root: this.root, on: this.on ?? null } } }); }).child("···"))))
      .when(Boolean(mine), el => el.child(div().px(14).pb(6).flex_none().text_size(11.5).text_color(t.accent).truncate().child(`${mine}…`)))
      // overflow_y_scrollbar() wraps the list, so its flex sizing never reached the panel's layout.
      .child(div().flex_1().min_h(44).relative()
        .child(v_flex().id("changes-list").absolute().inset_0().overflow_y_scroll().p(6).children(groups.flatMap(([title, list, staged]) => [...(title ? [div().px(8).pt(4).pb(2).flex_none().text_size(11).text_color(t.dim).child(`${title} (${list.length})`)] : []), ...list.map((f) => {
        const parts = f.path.split("/"), name = parts.pop();
        return h_flex().id(`change-${staged}-${f.path}`).h(28).flex_none().px(8).gap(8).items_center().rounded(7).cursor_pointer().when(shown === `${this.root}/${f.path}` || shown === inCommit("HEAD", `${this.root}/${f.path}`), (e) => e.bg(t.selected)).tooltip(`${f.path}\nClic: ver los cambios`).hover((s) => s.bg(t.hover)).on_click(e => this.pick(f, e.click_count > 1))
          .child(div().w(14).text_size(11).text_color(f.status === "A" ? t.ansi2 : f.status === "D" ? t.ansi1 : f.status === "U" ? t.ansi1 : t.blocked).child(f.status))
          .when(Boolean(name), e => e.child(fileIcon(name)))
          .child(h_flex().flex_1().min_w(0).child(div().text_color(t.dim).truncate().child(parts.length ? parts.join("/") + "/" : "")).child(div().max_w(260).min_w(0).truncate().child(name)))
          .when(f.add > 0, (e) => e.child(div().text_size(11).text_color(t.ansi2).child(`+${f.add}`))).when(f.del > 0, (e) => e.child(div().text_size(11).text_color(t.ansi1).child(`−${f.del}`)))
          .children(staged ? [act(`unstage-${f.path}`, "minus", "Cancelar el almacenamiento provisional", cx => this.git("Cancelar almacenamiento", (cx, at) => unstageFile(cx, at, f.path), cx))]
            : [...(f.fresh ? [] : [act(`discard-${f.path}`, "x", "Descartar los cambios", cx => this.git("Descartar los cambios", (cx, at) => discardFile(cx, at, f.path), cx))]), act(`stage-${f.path}`, "plus", "Almacenar provisionalmente", cx => this.git("Almacenar", (cx, at) => stageFile(cx, at, f.path), cx))]);
      })])).when(!this.files.length, (e) => e.child(div().p(8).text_color(t.dim).child(this.error || (this.loading ? "Leyendo los cambios…" : this.root ? "No hay cambios sin confirmar" : "Sin carpeta")))))
        .child(Scrollbar.vertical("changes-list").absolute().inset_0()))
      .when(this.limited, el => el.child(div().px(12).py(4).text_size(11).text_color(t.dim).child("Se muestran los primeros 1.000 archivos")))
      .when(Boolean(this.note), (e) => e.child(div().px(10).pb(8).text_size(11).text_color(t.ansi1).child(this.note)))
      .child(h_flex().flex_none().p(10).gap(8).border_t(1).border_color(t.border)
        .child(div().id("commit-message").flex_1().min_w(0).h(32).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text().on_mouse_down("left", (_e, cx) => cx.stop_propagation()).child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(div().id("commit").h(32).px(14).flex().items_center().rounded(8).bg(enabled ? t.solid : t.raised).text_color(enabled ? t.solid_foreground : t.dim).text_size(12).when(enabled, (e) => e.cursor_pointer()).on_click((_e, cx) => this.commit(cx)).child(this.busy ? "Confirmando…" : "Commit")));
  }
}
