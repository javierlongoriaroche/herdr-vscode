import { div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { spaces, panes, focused, exec, home, run, shared, setShared, window, openOverlay, checking, layout } from "herdr";
import { find } from "./panel.js";

/**
 * Prints every checkout of the workspace's outermost repo and of the repos directly inside it, and for each one's branch
 * what a pull would bring from the branch it follows and what a push would send to the remote branch of its name.
 */
const SCAN = `
top=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || top=$1
while [ "$(dirname "$top")" != "$HOME" ] && up=$(git -C "$(dirname "$top")" rev-parse --show-toplevel 2>/dev/null) && [ "$up" != "$HOME" ]; do top=$up; done
for repo in "$top" "$top"/*/; do
  repo=\${repo%/}
  [ -e "$repo/.git" ] || continue
  printf 'repo %s\\n' "$repo"
  git -C "$repo" worktree list --porcelain
  [ -d "$repo/.git" ] || [ "$repo" = "$top" ] || continue
  [ -n "$(git -C "$repo" remote)" ] || continue
  git -C "$repo" worktree list --porcelain | sed -n 's|^branch refs/heads/||p' | while read -r b; do
    up=$(git -C "$repo" rev-parse -q --verify --symbolic-full-name "$b@{u}" 2>/dev/null)
    pull=0; [ -n "$up" ] && pull=$(git -C "$repo" rev-list --count "refs/heads/$b..$up" 2>/dev/null)
    to=$(git -C "$repo" config "branch.$b.remote"); [ -n "$to" ] && [ "$to" != . ] || to=origin
    if git -C "$repo" show-ref -q --verify "refs/remotes/$to/$b"; then out=1; push=$(git -C "$repo" rev-list --count "refs/remotes/$to/$b..refs/heads/$b")
    else out=0; push=$(git -C "$repo" rev-list --count "refs/heads/$b" --not --remotes 2>/dev/null); fi
    printf 'counts %s %s %s %s %s\\n' "\${pull:-0}" "\${push:-0}" "$out" "$b" "\${up#refs/remotes/}"
  done
done`;

const base = (path) => path.split("/").filter(Boolean).pop() ?? path;

/** Groups the scan's output into repos, each with its checkouts, main one first. */
function parse(text) {
  const repos = [], seen = new Set();
  let repo = null, tree = null;
  for (const line of text.split("\n")) {
    const at = line.indexOf(" "), word = at < 0 ? line : line.slice(0, at), rest = at < 0 ? "" : line.slice(at + 1);
    if (word === "repo") { repo = { trees: [] }; repos.push(repo); tree = null; }
    else if (word === "worktree") {
      tree = seen.has(rest) ? null : { path: rest, branch: null };
      if (tree) { seen.add(rest); repo.trees.push(tree); }
    } else if (word === "counts") {
      const [pull, push, out, branch, from] = rest.split(" "), found = repo.trees.find(x => x.branch === branch);
      if (found) Object.assign(found, { pull: Number(pull), push: Number(push), published: out === "1", from });
    } else if (tree && word === "branch") tree.branch = rest.replace(/^refs\/heads\//, "");
    else if (tree && (word === "prunable" || word === "bare")) { repo.trees = repo.trees.filter(x => x !== tree); tree = null; }
  }
  return repos.filter(r => r.trees.length);
}

/** How long the remotes' news is good for: when the tab opens again, and while it stays open. */
const REOPEN = 30000, OPEN = 180000;

/** Whether the source control tab is on screen. */
function visible() {
  const root = layout(), side = find(root, "sidebar");
  return window()?.active !== false && Boolean(side) && !side.hidden && find(root, "side-views")?.active === "scm";
}

/** The Worktrees block: picks which checkout Source Control shows, and opens or creates checkouts. */
export class Worktrees {
  constructor(cx) {
    this.repos = null;
    this.error = null;
    if (checking()) return;
    cx.timer.every(15000, cx => { if (window()?.active !== false) this.load(cx); });
    // The Git menu asks for a new look once it has changed something.
    globalThis[Symbol.for("vscode.worktrees")] = () => { this.stale = true; };
    cx.timer.every(500, cx => { if (this.stale) { this.stale = false; this.load(cx); } this.look(cx); });
    this.fetched = new Map();
  }

  place() {
    const space = spaces().find(s => s.active), f = focused();
    const tabs = new Set((space?.tabs ?? []).map(x => x.id)), all = panes();
    const last = globalThis[Symbol.for("vscode.anchor")];
    const pane = all.find(p => p.pane === f?.pane && p.cwd) ?? all.find(p => p.pane === last?.get(space?.id) && p.cwd) ?? all.find(p => tabs.has(p.tab) && p.cwd);
    return { space, cwd: pane?.cwd || space?.folder || home(), on: space?.machine ?? null };
  }

  load(cx) {
    const { cwd, on } = this.place(), key = JSON.stringify([cwd, on]);
    if (this.loading === key) return;
    this.key = this.loading = key;
    cx.spawn(async cx => {
      let repos = null, error = null;
      try {
        const r = await exec("sh", ["-c", SCAN, "worktrees", cwd], { on });
        if (r.code === 0 || r.stdout) repos = parse(r.stdout); else error = r.stderr.trim();
      } catch (e) { error = String(e); }
      if (this.loading === key) this.loading = null;
      if (this.key !== key) return;
      this.repos = repos;
      this.error = error;
      cx.notify();
    });
  }

  /** Asks the remotes for news when the tab opens, and every few minutes while it's open. It never asks for a password. */
  look(cx) {
    const open = visible(), opened = open && !this.wasOpen;
    if (open && (!this.repos?.length || this.loading)) return;
    this.wasOpen = open;
    const key = this.key, on = this.place().on, last = this.fetched.get(key);
    if (!open || this.fetching || shared("vscode.gitBusy") || (last && Date.now() - last.at < (opened ? REOPEN : OPEN))) return;
    this.fetching = true;
    globalThis[Symbol.for("vscode.fetching")] = Date.now();
    cx.notify();
    const roots = this.repos.map(r => r.trees[0].path);
    cx.spawn(async cx => {
      const failed = (await Promise.all(roots.map(async root => {
        try {
          const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_ASKPASS=true", "SSH_ASKPASS_REQUIRE=never", "git", "-c", "maintenance.auto=false", "-c", "gc.auto=0", "fetch", "--all", "--quiet", "--no-write-fetch-head"], { cwd: root, on, timeout: 60000 });
          return r.code === 0 ? null : `${base(root)}: ${r.stderr.trim().split("\n")[0]}`;
        } catch (error) { return `${base(root)}: ${String(error?.message ?? error)}`; }
      }))).filter(Boolean);
      this.fetched.set(key, { at: Date.now(), failed });
      this.fetching = false;
      globalThis[Symbol.for("vscode.fetching")] = 0;
      this.stale = true;
      cx.notify();
    });
  }

  open(path, on) {
    const at = panes().find(p => p.cwd === path && spaces().some(s => (s.machine ?? null) === on && s.tabs.some(x => x.id === p.tab)));
    const space = at && spaces().find(s => s.tabs.some(x => x.id === at.tab));
    if (space) run("space.select", { id: space.id });
    else run("space.new", { folder: path, machine: on ?? "" });
  }

  render(t, cx) {
    const { space, cwd, on } = this.place();
    if (!checking() && this.key !== JSON.stringify([cwd, on])) this.load(cx);
    const picked = shared("vscode.checkout");
    const chosen = picked?.space === space?.id ? picked?.path : null;
    const trees = (this.repos ?? []).flatMap(r => r.trees);
    const shown = chosen ?? trees.filter(x => cwd === x.path || cwd.startsWith(x.path + "/")).sort((a, b) => b.path.length - a.path.length)[0]?.path;
    const button = (id, icon, label, action) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim)
      .hover(s => s.bg(t.raised).text_color(t.foreground)).tooltip(label).accessibility_label(label)
      .on_mouse_down("left", (_e, cx) => cx.stop_propagation()).on_click((_e, cx) => { cx.stop_propagation(); action(); })
      .child(svg(`mods/workspace-chrome/${icon}.svg`).size(13));
    const git = tree => openOverlay({ mod: "vscode-git", kind: "popup", frame: "none", at: "pointer", width: 564, height: 440, props: { menu: { root: tree.path, on } } });
    const commits = n => `${n} ${n === 1 ? "commit" : "commits"}`;
    const about = tree => [tree.path, tree.branch ?? "sin rama", tree.pull ? `↓ ${commits(tree.pull)} por incorporar de ${tree.from}` : null, tree.push ? `↑ ${commits(tree.push)} por subir${tree.published ? "" : " (rama sin publicar)"}` : null].filter(Boolean).join("\n");
    const row = (tree, main) => h_flex().id(`tree-${tree.path}`).h(28).flex_none().pl(main ? 8 : 24).pr(4).gap(7).items_center().rounded(7).cursor_pointer()
      .when(tree.path === shown, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).tooltip(about(tree))
      .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); git(tree); })
      .on_click(() => setShared("vscode.checkout", chosen === tree.path ? null : { space: space?.id, path: tree.path }))
      .child(svg(`mods/workspace-chrome/${main ? "folder" : "git-branch"}.svg`).size(14).flex_none().text_color(main ? t.muted : t.dim))
      .child(div().flex_none().max_w(120).truncate().text_color(t.foreground).child(base(tree.path)))
      .child(div().flex_1().min_w(0).truncate().text_size(11.5).text_color(t.dim).child(tree.branch ?? "sin rama"))
      .when(tree.pull > 0, el => el.child(div().flex_none().text_size(11.5).text_color(t.accent).child(`↓${tree.pull}`)))
      .when(tree.push > 0, el => el.child(div().flex_none().text_size(11.5).text_color(t.ansi2).child(`↑${tree.push}`)))
      .when(main, el => el.child(button(`new-${tree.path}`, "plus", "Nuevo worktree", () =>
        openOverlay({ mod: "worktree", kind: "dialog", width: 440, height: 260, props: { folder: tree.path, machine: on, action: "new" } }))))
      .child(button(`open-${tree.path}`, "terminal", "Abrir en un espacio", () => this.open(tree.path, on)))
      .child(div().id(`git-${tree.path}`).size(22).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.dim).hover(s => s.bg(t.raised).text_color(t.foreground)).tooltip("Más acciones de Git").accessibility_label("Más acciones de Git")
        .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); git(tree); }).on_click((_e, cx) => cx.stop_propagation()).child("···"));
    const failed = this.fetched?.get(this.key)?.failed ?? [];
    const empty = this.error || (this.repos ? "Aquí no hay repositorios de Git" : "Leyendo los worktrees…");
    return v_flex().size_full().min_h(0).overflow_hidden().text_size(13)
      .child(h_flex().h(32).flex_none().px(14).items_center().text_size(12.5).font_medium().text_color(t.foreground).child("Worktrees").child(div().flex_1())
        .when(Boolean(this.fetching), el => el.child(div().text_size(11).text_color(t.dim).child("Consultando el remoto…")))
        .when(!this.fetching && failed.length > 0, el => el.child(div().id("fetch-failed").text_size(11).text_color(t.blocked).tooltip(failed.join("\n")).child("Remoto no disponible"))))
      .child(v_flex().id("worktree-list").flex_1().min_h(0).overflow_y_scroll().px(6).pb(6)
        .children((this.repos ?? []).flatMap(r => r.trees.map((tree, i) => row(tree, i === 0))))
        .when(!trees.length, el => el.child(div().p(8).text_color(t.dim).child(empty))));
  }
}
