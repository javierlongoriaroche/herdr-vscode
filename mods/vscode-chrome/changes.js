import { spaces, panes, focused, exec, window, shared, setShared } from "herdr";

/** The folder the source control panel is about: the checkout picked there, else the last terminal used in the space. */
function location() {
  const space = spaces().find(s => s.active), picked = shared("vscode.checkout"), on = space?.machine ?? null;
  if (picked?.path && picked.space === space?.id) return { cwd: picked.path, on };
  const all = panes(), tabs = new Set((space?.tabs ?? []).map(x => x.id)), last = globalThis[Symbol.for("vscode.anchor")]?.get(space?.id), here = focused()?.pane;
  const pane = all.find(p => p.pane === here && p.cwd) ?? all.find(p => p.pane === last && p.cwd) ?? all.find(p => tabs.has(p.tab) && p.cwd);
  return { cwd: pane?.cwd || space?.folder, on };
}

/** Counts the changed files for the source control icon, less often where Git is slow. */
export class Changes {
  constructor() { this.next = 0; this.key = null; }

  tick(cx) {
    if (window()?.active === false || this.asking) return;
    const { cwd, on } = location(), key = JSON.stringify([cwd, on]);
    if (key === this.key && Date.now() < this.next) return;
    this.key = key;
    this.asking = true;
    cx.spawn(async () => {
      const started = Date.now();
      let count = 0;
      try {
        const r = cwd ? await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd, on }) : null;
        if (r?.code === 0) count = r.stdout.split("\0").filter(Boolean).length;
      } catch {}
      this.asking = false;
      this.next = Date.now() + Math.min(60000, Math.max(3000, 10 * (Date.now() - started)));
      if ((shared("vscode.changes") ?? 0) !== count) setShared("vscode.changes", count);
    });
  }
}
