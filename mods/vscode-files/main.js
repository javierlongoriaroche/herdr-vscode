// A lazy file browser for the focused pane's folder, with bounded read-only previews.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, Input, InputState, ScrollHandle } from "gpui-base";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, shared, checking, openOverlay } from "herdr";
import { seti } from "./seti.js";
import { keepKeys } from "./keys.js";
import { openFile, group, focusedGroup, describe } from "./open.js";
import { menuFor, perform, actionFor, rename, base, parent, outermost } from "./actions.js";
import { FileMenu, AskDialog, NameDialog, openMenu } from "./menu.js";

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
  const space = spaces().find(s => s.active), f = focused();
  const pane = anchor(space, f?.pane ? panes().find(p => p.pane === f.pane) : null);
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
const LANG = { ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

export default class Files extends View {
  init(_props, cx) {
    if (props()?.menu) { this.menu = new FileMenu(props().menu, cx); return; }
    if (props()?.ask) { this.menu = new AskDialog(props().ask, cx); return; }
    if (props()?.name) { this.menu = new NameDialog(props().name, cx); return; }
    this.scroll = ScrollHandle.new();
    this.marked = new Set();
    this.order = [];
    this.handle = cx.focus_handle();
    this.renamedAt = Date.now();
    if (!checking()) {
      globalThis[Symbol.for("vscode.filesView")] = this;
      keepKeys(cx, [{ keystroke: "f2", action: "vscode-files::rename", context: "VscodeFiles" }]);
    }
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {};
    this.refresh(cx);
    cx.timer.every(500, cx => this.refreshIfDue(cx));
  }

  /** What the menu and the keys act on: an item, or all the selected ones when it's among them. */
  target(path, dir) {
    const many = this.marked.size > 1 && this.marked.has(path) ? outermost([...this.marked].map(p => under(this.root, p))) : [];
    return { path: under(this.root, path), dir, root: this.root, on: this.on ?? null, ...(many.length > 1 ? { paths: many } : {}) };
  }

  /** Selects a row: alone, with Ctrl added or taken away, with Shift up to it. True when it was alone. */
  mark(path, dir, { control, platform, shift } = {}) {
    if (shift && this.selected) {
      const a = this.order.findIndex(x => x.path === this.selected.path), b = this.order.findIndex(x => x.path === path);
      if (a >= 0 && b >= 0) { this.marked = new Set(this.order.slice(Math.min(a, b), Math.max(a, b) + 1).map(x => x.path)); return false; }
    }
    this.selected = { path, dir };
    if (!control && !platform) { this.marked = new Set([path]); return true; }
    if (this.marked.has(path) && this.marked.size > 1) this.marked.delete(path); else this.marked.add(path);
    return false;
  }

  /** The folder a row stands for when something is dropped on it. */
  folderOf(path, dir) { return dir ? path : path.includes("/") ? parent(path) : ""; }

  /** Asks to move what's being dragged to a folder. */
  drop(folder) {
    const from = this.pressed, to = folder ? under(this.root, folder) : this.root;
    this.pressed = this.over = null;
    if (!from) return;
    const { path, paths = [path] } = this.target(from.path, from.dir);
    if (paths.every(p => parent(p) === to) || paths.some(p => to === p || to.startsWith(`${p}/`))) return;
    openOverlay({ mod: "vscode-files", kind: "dialog", width: 460, height: 170, props: { ask: { kind: "move", paths, folder: to, on: this.on ?? null } } });
  }

  /** Has the list open the folders down to an item and select it. */
  reveal(path) { if (this.root && path?.startsWith(`${this.root}/`)) this.wanted = path.slice(this.root.length + 1); }

  async showWanted(path, cx) {
    const context = this.context, parts = path.split("/").slice(0, -1);
    try {
      for (let i = 1; i <= parts.length; i++) {
        const folder = parts.slice(0, i).join("/");
        this.folders.add(folder);
        if (!this.entries.has(folder)) await this.loadFolder(folder, context);
        if (!this.current(context)) return;
      }
      const list = this.entries.get(this.folderOf(path, false)), entry = list?.find(e => e.name === base(path));
      if (!entry) { await this.loadFolder(this.folderOf(path, false), context); if (!this.current(context)) return; }
      this.selected = { path, dir: Boolean((entry ?? this.entries.get(this.folderOf(path, false))?.find(e => e.name === base(path)))?.dir) };
      this.marked = new Set([path]);
      cx.notify();
      await cx.sleep(60);
      const at = this.order.findIndex(x => x.path === path);
      if (at >= 0) this.scroll.scroll_to_item(at);
      cx.notify();
    } catch {}
  }

  collapse(cx) { this.folders.clear(); for (const key of [...this.entries.keys()]) if (key) this.entries.delete(key); cx.notify(); }

  /** Asks for a new file or folder, next to what's selected. */
  add(kind) {
    const at = this.selected ? this.folderOf(this.selected.path, this.selected.dir) : "";
    openOverlay({ mod: "vscode-files", kind: "dialog", width: 460, height: 190, props: { name: { kind, folder: at ? under(this.root, at) : this.root, on: this.on ?? null } } });
  }

  /** Turns a row into a text field with the name selected, up to its extension. */
  startRename(path, cx) {
    const name = base(path), input = InputState.new({ value: name }), dot = name.lastIndexOf(".");
    input.set_selected_range({ start: 0, end: dot > 0 ? dot : name.length });
    this.renaming = { path, input };
    input.on("submit", (_e, cx) => this.endRename(true, cx));
    cx.timer.after(60, cx => {
      input.focus();
      input.on("blur", (_e, cx) => { if (this.renaming?.input === input) this.endRename(false, cx); });
      cx.notify();
    });
  }

  endRename(save, cx) {
    const { path, input } = this.renaming ?? {};
    if (!path) return;
    this.renaming = null;
    this.handle.focus();
    const from = under(this.root, path), on = this.on ?? null, root = this.root, name = input.value();
    if (save) perform({ label: "Cambiar nombre", run: async cx => {
      const to = await rename(from, name, on);
      if (!to || this.root !== root) return;
      const next = to.slice(root.length + 1);
      this.selected = { ...this.selected, path: next };
      this.marked = new Set([next]);
      if (this.folders.has(path)) for (const f of [...this.folders]) if (f === path || f.startsWith(`${path}/`)) { this.folders.delete(f); this.entries.delete(f); this.folders.add(next + f.slice(path.length)); }
      this.reload(cx);
    } }, cx);
    cx.notify();
  }

  /** Lists the folders again now. */
  reload(cx) { this.stale(); this.refreshIfDue(cx); }

  /** Has the next check list the folders again. */
  stale() { if (this.context) { this.context.dirtyAt = Date.now() + 1; this.context.watchAt = 0; } }

  key(e, cx) {
    if (this.renaming) {
      if (e.key !== "escape") return;
      this.endRename(false, cx);
    } else {
      const id = this.selected && actionFor(e), item = id && menuFor(this.target(this.selected.path, this.selected.dir)).find(x => x?.id === id);
      if (!item) return;
      perform(item, cx);
    }
    cx.stop_propagation();
    cx.notify();
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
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

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.selected = null; this.marked = new Set(); this.pressed = this.over = this.wanted = null; this.pending = new Set(); this.marks = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        const marks = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            marks[under(root, entry.slice(3))] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "Este archivo ya no existe"; return; }
        if (text.includes("\0")) { this.fileError = "Archivo binario, sin vista previa"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "No se puede mostrar (binario, demasiado grande o ilegible)"; }
      finally { cx.notify(); }
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const clip = shared("vscode.clip"), path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path), mark = this.marks[under(this.root, path)];
      this.order.push({ path, dir: entry.dir });
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => {
          if (this.renaming?.path === path) return;
          this.handle.focus();
          if (!this.mark(path, entry.dir, _e.modifiers)) { cx.notify(); return; }
          if (entry.dir) this.toggle(path, cx); else openFile(under(this.root, path), _e.click_count > 1);
        })
        .on_mouse_down("right", (_e, cx) => {
          cx.stop_propagation();
          if (!this.marked.has(path)) this.mark(path, entry.dir);
          this.selected = { path, dir: entry.dir };
          this.handle.focus();
          openMenu(this.target(path, entry.dir));
          cx.notify();
        })
        .on_mouse_down("left", () => { this.pressed = this.renaming ? null : { path, dir: entry.dir }; this.over = null; })
        .on_mouse_move((e, cx) => {
          if (!this.pressed) return;
          const over = e.pressed_button !== "left" ? null : this.pressed.path === path ? this.over : this.folderOf(path, entry.dir);
          if (e.pressed_button !== "left") this.pressed = null;
          if (over !== this.over) { this.over = over; cx.notify(); }
        })
        .on_mouse_up("left", (_e, cx) => {
          if (this.pressed && this.pressed.path !== path) { cx.stop_propagation(); this.drop(this.folderOf(path, entry.dir)); } else this.pressed = this.over = null;
          cx.notify();
        })
        .when(this.marked.has(path), el => el.bg(t.selected)).when(entry.dir && this.over === path, el => el.bg(t.accent + "44"))
        .border_1().border_color(this.selected?.path === path ? t.accent + "88" : t.accent + "00")
        .when(clip?.cut && clip.paths?.includes(under(this.root, path)), el => el.opacity(0.5))
        .when(!entry.dir && this.shownFile === under(this.root, path), el => el.bg(t.selected))
        .child(entry.dir ? svg(`mods/vscode-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .when(!entry.dir, el => el.child(fileIcon(entry.name)))
        .child(this.renaming?.path === path
          ? div().flex_1().min_w(0).child(Input.new(this.renaming.input).h(22).px(5).rounded(3).border_1().border_color(t.accent).bg(t.background).text_size(13).text_color(t.foreground))
          : div().flex_1().min_w(0).truncate().child(entry.name))
        .when(Boolean(mark), el => el.child(div().text_size(11).text_color(mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.blocked).child(mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  render(cx) {
    if (this.menu) return this.menu.render(theme());
    const ask = shared("vscode.rename");
    if (ask && ask.at > this.renamedAt && this.root) {
      this.renamedAt = ask.at;
      if (ask.path.startsWith(`${this.root}/`)) cx.timer.after(20, cx => { this.startRename(ask.path.slice(this.root.length + 1), cx); cx.notify(); });
    }
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const was = this.shownFile;
    this.shownFile = (space => space && group(focusedGroup(space)).active)(spaces().find(s => s.active)?.id);
    // Follow the editor: the file it shows gets selected here, unless it was opened from here.
    if (was !== this.shownFile && this.shownFile && !(this.selected && under(this.root, this.selected.path) === this.shownFile)) this.reveal(describe(this.shownFile).file);
    if (this.wanted && this.entries.has("") && !this.renaming) { const path = this.wanted; this.wanted = null; cx.timer.after(10, cx => { cx.spawn(cx => this.showWanted(path, cx)); }); }
    this.order = [];
    const tool = (id, icon, tip, action) => div().id(id).size(20).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).accessibility_label(tip)
      .on_click((_e, cx) => action(cx)).child(svg(icon).size(14));
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    return v_flex().id("files").track_focus(this.handle).key_context("VscodeFiles").on_action("vscode-files::rename", (_e, cx) => { if (this.selected && !this.renaming) this.startRename(this.selected.path, cx); cx.notify(); }).on_key_down((e, cx) => this.key(e, cx)).size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Archivos"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? ""))
        .when(!this.file && Boolean(this.root), el => el.child(h_flex().flex_none().mr(-6)
          .child(tool("files-new", "mods/workspace-chrome/plus.svg", "Nuevo archivo", () => this.add("file")))
          .child(tool("files-new-folder", "mods/workspace-chrome/folder-plus.svg", "Nueva carpeta", () => this.add("folder")))
          .child(tool("files-collapse", "mods/workspace-chrome/minus.svg", "Plegar todas las carpetas", cx => this.collapse(cx))))))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).on_mouse_up("left", (_e, cx) => { if (this.pressed) { this.drop(""); cx.notify(); } }).p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Leyendo los archivos…" : this.root ? "Sin archivos" : "Sin carpeta"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("Lista limitada a 500 elementos por carpeta y 5.000 en total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().p(12).text_color(t.dim).child(this.fileError || "Leyendo el archivo…")));
  }
}
