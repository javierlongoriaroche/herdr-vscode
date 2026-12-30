import { spaces, panes, terminals, focused, run, hc, window, layout, setShared, shared, notify } from "herdr";

const LABEL = "vscode.panel";
export const EMPTY = { mod: "vscode-chrome", props: { part: "shell" } };

/** Finds a layout node by id. */
export function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

/** The view showing in the panel under the editor, or null when it's closed. */
export function panelView(root = layout()) {
  const panel = find(root, "panel");
  return !panel || panel.hidden ? null : find(panel, "panel-views")?.active;
}

/** Gives the keyboard to the chat. */
function focusChat() {
  const tab = spaces().find(s => s.active)?.tabs.find(x => x.active), pane = panes().find(p => p.tab === tab?.id);
  if (pane) run("pane.focus", { pane: pane.pane });
}

/** Closes the panel. The keyboard goes back to the chat if it was in the panel's terminal. */
export function closePanel() {
  const here = focused(), inside = Boolean(here?.terminal) && here.pane === null;
  run("layout.hide", { id: "panel" });
  if (inside) focusChat();
}

export function openPanel(view) {
  run("layout.select", { stack: "panel-views", child: view });
  run("layout.show", { id: "panel" });
  if (view === "panel-shell") globalThis[Symbol.for("vscode.shellFocus")] = Date.now();
}

/** Shows a view of the panel, or closes the panel when that view is already showing. */
export const togglePanel = (view) => panelView() === view ? closePanel() : openPanel(view);

/** Ends the terminal in the panel. */
export function endShell() {
  const terminal = find(layout(), "panel-shell")?.content?.terminal;
  if (terminal) hc(["kill", terminal]);
}

/**
 * Keeps one shell for each space, apart from its tabs, and shows the active space's in the panel.
 * A shell starts the first time its space shows the panel, and ends with its space.
 */
export class Shells {
  constructor() { this.shown = null; this.gone = new Map(); this.born = Date.now(); }

  say(text) { if ((shared("vscode.shell") ?? null) !== text) setShared("vscode.shell", text); }

  tick(cx) {
    if (window()?.active === false) return;
    const all = terminals(), live = all.filter(x => x.labels?.[LABEL] && x.state === "live");
    this.clean(live);
    if (this.repair()) return;
    if (panelView() !== "panel-shell") { this.shown = null; this.failed = null; return; }
    const space = spaces().find(s => s.active), mine = live.find(x => x.labels[LABEL] === space?.id);
    if (!space || space.machine) { this.say(space ? "Esta terminal solo funciona en los spaces de este ordenador" : "Abre un space para usar la terminal"); this.put(EMPTY); return; }
    if (mine) {
      this.shown = space.id;
      this.starting = null;
      if (this.put({ terminal: mine.address })) { this.focus(mine.address); this.type(mine.address, cx); }
      return;
    }
    if (this.shown === space.id) { this.shown = null; closePanel(); return; }
    if (this.starting === space.id || this.failed === space.id || (!all.length && Date.now() - this.born < 3000)) return;
    this.start(space, cx);
  }

  start(space, cx) {
    const tab = space.tabs.find(x => x.active), cwd = panes().find(p => p.tab === tab?.id && p.cwd)?.cwd || space.folder;
    this.starting = space.id;
    this.say("Abriendo la terminal…");
    this.put(EMPTY);
    cx.spawn(async () => {
      let error = null;
      try {
        const r = await hc(["run", "--bg", "--no-parent", "--no-notify", "--keep", "--rm", "--json", "--label", `${LABEL}=${space.id}`, ...(cwd ? ["--cwd", cwd] : [])]);
        if (r.code !== 0) error = r.stderr.trim() || r.stdout.trim();
      } catch (e) { error = String(e?.message ?? e); }
      if (error === null) return;
      this.starting = null;
      this.failed = space.id;
      this.say(`No se ha podido abrir la terminal: ${error}`);
    });
  }

  /** Herdr takes a terminal's block out of the layout when it ends: puts an empty one back, and closes the panel if it was showing. */
  repair() {
    const root = layout(), views = find(root, "panel-views");
    if (!views || find(views, "panel-shell")) return false;
    if (Date.now() - (this.repaired ?? 0) < 1000) return true;
    this.repaired = Date.now();
    const tree = JSON.parse(JSON.stringify(root)), panel = find(tree, "panel"), stack = find(tree, "panel-views"), ended = this.shown !== null;
    stack.children.push({ id: "panel-shell", type: "block", content: EMPTY });
    if (ended) { panel.hidden = true; stack.active = "panel-shell"; }
    this.shown = null;
    run("layout.set", { layout: tree });
    if (ended) focusChat();
    return true;
  }

  /** Puts content in the panel. True once it's there. */
  put(content) {
    const root = layout(), text = JSON.stringify(content);
    if (JSON.stringify(find(root, "panel-shell").content) === text) return true;
    if (this.asked === text && Date.now() - this.askedAt < 1000) return false;
    this.asked = text;
    this.askedAt = Date.now();
    const tree = JSON.parse(JSON.stringify(root));
    find(tree, "panel-shell").content = content;
    run("layout.set", { layout: tree });
    return false;
  }

  /** Types a line asked for from the menus, unless a program is running there. */
  type(terminal, cx) {
    const key = Symbol.for("vscode.shellRun"), asked = globalThis[key];
    if (!asked) return;
    globalThis[key] = null;
    if (Date.now() - asked.at > 8000) return;
    cx.spawn(async () => {
      const { foreground } = JSON.parse((await hc(["get", terminal, "--json"])).stdout);
      if (!/^-?(ba|z|fi|da|k)?sh$/.test(foreground?.name ?? "")) { notify({ title: "La terminal está ocupada", body: `Ahora ejecuta «${foreground?.name ?? "otro programa"}». Termínalo y vuelve a probar.` }); return; }
      const away = asked.dir && asked.dir !== foreground.cwd;
      await hc(["send", terminal, away ? `(cd '${asked.dir.replace(/'/g, "'\\''")}' && ${asked.text})` : asked.text]);
      run("pane.focus", { terminal });
    });
  }

  /** Gives the terminal the keyboard when the person has just opened it. */
  focus(terminal) {
    const key = Symbol.for("vscode.shellFocus"), at = globalThis[key];
    if (!at) return;
    globalThis[key] = null;
    if (Date.now() - at < 5000) run("pane.focus", { terminal });
  }

  /** Ends the shells of closed spaces, after a while without them: the list can be empty for a moment. */
  clean(live) {
    const open = new Set(spaces().map(s => s.id));
    for (const { address, labels } of live) {
      if (!open.size || open.has(labels[LABEL])) { this.gone.delete(address); continue; }
      if (!this.gone.has(address)) this.gone.set(address, Date.now());
      else if (Date.now() - this.gone.get(address) > 10000) { this.gone.set(address, Infinity); hc(["kill", address]); }
    }
  }
}
