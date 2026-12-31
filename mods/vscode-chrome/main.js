import { View, div, svg, image } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, agents, focused, theme, run, props, window, layout, openOverlay, settings, shared, setShared, nextCommand, checking } from "herdr";
import { Worktrees } from "./worktrees.js";
import { Repo } from "./repo.js";
import { Changes } from "./changes.js";
import { find, panelView, togglePanel, openPanel, closePanel, endShell, Shells } from "./panel.js";
import { activeDoc, openFile, inCommit } from "./open.js";
import { go, hide, showAll } from "./hidden.js";

const VIEWS = [
  { id: "explorer", label: "Archivos, espacios y agentes", icon: "mods/workspace-chrome/files.svg" },
  { id: "search", label: "Buscar", icon: "mods/workspace-chrome/search.svg" },
  { id: "scm", label: "Control de código y worktrees", icon: "mods/workspace-chrome/git-branch.svg" },
];

/** Shows a sidebar view, or hides the sidebar when that view is already showing. */
function pickView(id) {
  const root = layout();
  const sidebar = find(root, "sidebar");
  if (!sidebar?.hidden && find(root, "side-views")?.active === id) {
    run("layout.hide", { id: "sidebar" });
    return;
  }
  run("layout.select", { stack: "side-views", child: id });
  if (sidebar?.hidden) run("layout.show", { id: "sidebar" });
}

/** Shows the past Claude sessions in the agents' panel, or goes back to the chat. */
function toggleSessions() {
  const root = layout();
  if (find(root, "agent-panel")?.hidden) run("layout.show", { id: "agent-panel" });
  run("layout.select", { stack: "agent-views", child: find(root, "agent-views")?.active === "sessions" && !find(root, "agent-panel")?.hidden ? "main" : "sessions" });
}

/** Shows the Search view and moves the keyboard to it, with the editor's selected text. */
function searchFiles(replace = false) {
  const root = layout(), code = activeDoc()?.code;
  if (find(root, "side-views")?.active !== "search") run("layout.select", { stack: "side-views", child: "search" });
  if (find(root, "sidebar")?.hidden) run("layout.show", { id: "sidebar" });
  const { start, end } = code?.selected_range() ?? { start: 0, end: 0 }, text = end > start && end - start < 200 ? code.value().slice(start, end) : "";
  setShared("vscode.search", { at: Date.now(), text: text.includes("\n") ? "" : text, ...(replace ? { replace } : {}) });
}

/** Goes to the first agent that waits for an answer. */
function answer() {
  const waiting = agents().find(a => a.status === "blocked"), root = layout();
  if (!waiting) return;
  if (find(root, "agent-panel")?.hidden) run("layout.show", { id: "agent-panel" });
  if (find(root, "agent-views")?.active !== "main") run("layout.select", { stack: "agent-views", child: "main" });
  run("agent.focus", { terminal: waiting.address });
}

/** Drops the status glyph an agent puts before its title. */
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();

/** A tab's given name, else its agent's live title, else its program. */
function tabName(tab, lead) {
  const program = lead?.program?.name;
  if (tab.named && tab.name !== program) return tab.name;
  return (lead?.program?.agent && clean(lead.title)) || program || "Terminal";
}

const stop = (_e, cx) => cx.stop_propagation();

/** Moves among the listed spaces, or hides the one in use. These live here because the list isn't always on screen. */
function spaceCommand(name) {
  const active = spaces().find(s => s.active);
  if (name === "hide") { if (active) hide(active.id); }
  else if (name === "showall") showAll();
  else go(name);
}

/** Leaves the keyboard in the editor when a click on the status bar took it from there. */
function keepKeyboard(doc) { if (doc?.used) globalThis[Symbol.for("vscode.editorView")]?.back(); }

/** What the status bar says of the TypeScript server, or null when it has nothing to do with the open file. */
function typesLabel(doc) {
  const types = globalThis[Symbol.for("vscode.types")];
  if (types?.state === "opening") return "TypeScript: abriendo…";
  if (types?.state === "on") return `TypeScript: ${types.mb >= 1000 ? `${(types.mb / 1024).toFixed(1).replace(".", ",")} GB` : types.mb ? `${types.mb} MB` : "sí"}`;
  return types && doc?.code && doc.on === null && /\.[cm]?[jt]sx?$/.test(doc.file ?? "") ? "TypeScript: no" : null;
}

/** The names of the menus, as in the vscode-menubar mod, which draws them once one is open. */
const MENUS = ["Archivo", "Editar", "Selección", "Ver", "Ir", "Ejecutar", "Terminal", "Ayuda"];
/** Herdr keeps popups 8px away from the window's edges: the names start there too, so both bars match. */
const MENUS_AT = 40, MENUS_TOP = 8;

/** Where the open menu goes: over the names, with room for the last one's items. */
function menuPlace() {
  const zoom = Number(settings().zoom) || 1, { width = 1200, height = 800 } = globalThis.window?.viewport_size?.() ?? {};
  return { kind: "popup", frame: "none", at: { x: MENUS_AT * zoom, y: MENUS_TOP * zoom }, width: Math.floor(Math.min(860, width / zoom - MENUS_AT - 8)), height: Math.floor(Math.min(700, height / zoom - 20)) };
}

export default class VscodeChrome extends View {
  init(_props, cx) {
    this.scroll = ScrollHandle.new();
    this.pressed = null;
    if (props()?.part === "activity" && !checking()) cx.spawn(async () => { for (;;) { const command = await nextCommand(); if (command === "search") searchFiles(); else if (command === "problems") togglePanel("panel-problems"); else if (command === "terminal") togglePanel("panel-shell"); else if (command === "answer") answer(); else if (command === "endshell") endShell(); else if (command === "replace") searchFiles(true); else if (command === "sessions") toggleSessions(); else if (command.startsWith("space-")) spaceCommand(command.slice(6)); } });
    // The cursor moves without an event: look a few times a second, and redraw only when it did.
    this.repo = new Repo();
    if (props()?.part === "activity" && !checking()) { this.shells = new Shells(); this.changes = new Changes(); cx.timer.every(150, cx => { this.shells.tick(cx); this.changes.tick(cx); }); }
    if (props()?.part === "status" && !checking()) cx.timer.every(250, cx => {
      const doc = this.editor(), space = spaces().find(s => s.active), pane = panes().find(p => p.pane === focused()?.pane);
      if (window()?.active !== false) this.repo.follow(doc?.what ? doc.what.file.slice(0, doc.what.file.lastIndexOf("/")) : doc?.file ? doc.file.slice(0, doc.file.lastIndexOf("/")) : pane?.cwd ?? space?.folder, space?.machine ?? null, cx);
      const now = this.cursor();
      this.repo.blame(doc, Number(/^Ln (\d+)/.exec(now ?? "")?.[1]), cx);
      const types = typesLabel(doc);
      if (now !== this.at || doc?.plain !== this.plain || types !== this.types) { this.at = now; this.plain = doc?.plain; this.types = types; cx.notify(); }
    });
    if (props()?.part === "worktrees") this.worktrees = new Worktrees(cx);
  }

  editor() { return activeDoc(); }

  /** "Ln 3, Col 8" for the shown file, or null. */
  cursor() {
    const editor = this.editor();
    if (!editor?.code) return null;
    const { start, end } = editor.code.selected_range(), key = `${editor.key}|${start}|${end}`;
    if (key === this.cursorKey) return this.place;
    this.cursorKey = key;
    const before = editor.code.value().slice(0, end).split("\n");
    return this.place = `Ln ${before.length}, Col ${before.at(-1).length + 1}${end > start ? ` (${end - start} seleccionados)` : ""}`;
  }

  title(t) {
    const w = window();
    const space = spaces().find(s => s.active);
    const button = (id, icon, label, action) => div().id(id).w(40).h_full().flex_none().flex().items_center().justify_center()
      .text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(label).accessibility_label(label)
      .on_mouse_down("left", stop).on_click(() => run(action)).child(svg(`mods/tabs/win-${icon}.svg`).size(14));
    const side = () => h_flex().flex_1().h_full().items_center();
    globalThis[Symbol.for("vscode.menubar")] = (open, editor, key) => { const place = menuPlace(); openOverlay({ mod: "vscode-menubar", ...place, props: { open, editor, key, width: place.width, height: place.height } }); };
    const menu = (label, i) => div().id(`title-menu-${i}`).h(19).px(8).flex_none().flex().items_center().rounded(5).cursor_pointer().hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", (_e, cx) => { cx.stop_propagation(); globalThis[Symbol.for("vscode.menubar")](i, Boolean(activeDoc()?.used)); }).child(label);
    return h_flex().size_full().items_center().bg(t.raised).text_size(12.5).text_color(t.muted)
      .child(side().pl(16).child(image("frame/welcome/herdr.png").size(16).flex_none().rounded(4)).child(div().w(MENUS_AT - 32).flex_none()).children(MENUS.map(menu)))
      .child(h_flex().id("command-center").w(380).min_w(0).h(24).px(10).gap(7).items_center().justify_center().rounded(6)
        .bg(t.chrome).border_1().border_color(t.border).hover(s => s.bg(t.hover)).cursor_pointer().tooltip("Comandos")
        .on_mouse_down("left", stop).on_click(() => run("app.palette"))
        .child(svg("mods/workspace-chrome/search.svg").size(12).flex_none())
        .child(div().min_w(0).truncate().child(space?.name ?? "Herdr")))
      .child(side().justify_end()
        .children([["sidebar", "panel-left", "Mostrar u ocultar la barra lateral"], ["agent-panel", "panel-right", "Mostrar u ocultar el panel de agentes"]].map(([id, icon, label]) =>
          div().id(`toggle-${id}`).size(26).mr(4).flex_none().flex().items_center().justify_center().rounded(5).text_color(find(layout(), id)?.hidden ? t.dim : t.foreground)
            .hover(s => s.bg(t.hover)).tooltip(label).accessibility_label(label).on_mouse_down("left", stop).on_click(() => run("layout.toggle", { id })).child(svg(`mods/workspace-chrome/${icon}.svg`).size(15))))
        .when(Boolean(w?.buttons), el => el
        .child(button("win-min", "min", "Minimizar", "window.minimize"))
        .child(button("win-max", w.maximized ? "restore" : "max", w.maximized ? "Restaurar" : "Maximizar", "window.maximize"))
        .child(button("win-close", "close", "Cerrar la ventana", "window.close"))));
  }

  activity(t) {
    const root = layout();
    const open = find(root, "sidebar")?.hidden ? null : find(root, "side-views")?.active;
    const blocked = agents().filter(a => a.status === "blocked").length, changed = shared("vscode.changes") ?? 0;
    const item = (id, icon, label, on, action, badge = 0, urgent = true) => div().id(`activity-${id}`).relative().w_full().h(48).flex_none().flex().items_center().justify_center()
      .text_color(on ? t.foreground : t.dim).hover(s => s.text_color(t.foreground)).cursor_pointer()
      .tooltip(label).accessibility_label(label).on_click(action)
      .when(on, el => el.child(div().absolute().left(0).top(0).w(2).h_full().bg(t.foreground)))
      .child(svg(icon).size(22))
      .when(badge > 0, el => el.child(div().absolute().right(6).bottom(8).min_w(16).h(16).px(4).rounded(8).flex().items_center().justify_center()
        .bg(urgent ? t.blocked : t.accent).text_color(urgent ? "#ffffff" : t.accent_foreground).text_size(10).child(badge > 99 ? "99+" : String(badge))));
    return v_flex().size_full().bg(t.background).border_r(1).border_color(t.border)
      .children(VIEWS.map(v => item(v.id, v.icon, v.id === "scm" && changed ? `${v.label} (${changed} ${changed === 1 ? "archivo cambiado" : "archivos cambiados"})` : v.label, open === v.id, () => v.id === "search" && open !== "search" ? searchFiles() : pickView(v.id), v.id === "explorer" ? blocked : v.id === "scm" ? changed : 0, v.id !== "scm")))
      .child(div().flex_1())
      .child(item("import", "mods/workspace-chrome/folder-plus.svg", "Importar workspaces de VS Code (Ctrl+Mayús+I)", false, () => run("mod.open", { name: "vscode-import" })))
      .child(item("settings", "mods/workspace-chrome/settings.svg", "Ajustes", false, () => run("app.settings")));
  }

  tabs(t) {
    const space = spaces().find(s => s.active);
    const list = space?.tabs ?? [];
    const all = panes();
    const active = list.findIndex(tab => tab.active);
    const past = find(layout(), "agent-views")?.active === "sessions", shown = list[active]?.id;
    // Another tab of the same space was picked: its chat comes back over the sessions.
    if (past && this.shownSpace === space?.id && this.shownTab && shown && shown !== this.shownTab) run("layout.select", { stack: "agent-views", child: "main" });
    this.shownSpace = space?.id;
    this.shownTab = shown;
    if (active !== this.active) {
      this.active = active;
      if (active >= 0) this.scroll.scroll_to_item(active);
    }
    const item = (tab, i) => {
      const lead = all.find(p => p.tab === tab.id && p.program?.agent) ?? all.find(p => p.tab === tab.id);
      const program = lead?.program;
      const ink = tab.active ? t.foreground : t.muted;
      const name = tabName(tab, lead);
      return h_flex().id(`tab-${tab.id}`).relative().h_full().px(12).gap(7).flex_none().items_center().text_size(12.8).text_color(ink)
        .border_r(1).border_color(t.border).bg(tab.active ? t.background : t.canvas).when(!tab.active, el => el.hover(s => s.bg(t.hover)))
        .tooltip(name)
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = tab.id; if (e.click_count === 2) run("tab.rename", { id: tab.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed;
          this.pressed = null;
          if (from && from !== tab.id && list.some(x => x.id === from)) run("tab.move", { id: from, index: i + 1 });
          else { run("tab.select", { id: tab.id }); if (past) run("layout.select", { stack: "agent-views", child: "main" }); }
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: tab.id, space: space.id } } }); })
        .when(tab.active, el => el.child(div().absolute().top(0).left(0).w_full().h(1).bg(t.accent)))
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).flex_none().text_color(ink) : image(program.icon).size(14).flex_none()))
        .child(div().min_w(0).max_w(190).truncate().child(name))
        .when(tab.status === "working", el => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
        .when(tab.status === "blocked" || tab.status === "done", el => el.child(div().size(7).rounded(4).flex_none().bg(t[tab.status])))
        .child(div().id(`close-${tab.id}`).flex_none().text_color(t.dim).hover(s => s.text_color(t.foreground)).tooltip("Cerrar la pestaña").accessibility_label("Cerrar la pestaña")
          .on_mouse_down("left", stop).on_mouse_up("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: tab.id }); }).child(svg("mods/pane/close.svg").size(12)));
    };
    return h_flex().size_full().min_w(0).bg(t.canvas).items_center()
      .on_mouse_up("left", () => { this.pressed = null; })
      .child(h_flex().id("tab-scroll").h_full().flex_initial().min_w(0).overflow_x_scroll().track_scroll(this.scroll).children(list.map(item)))
      .child(div().id("tab-new").size(26).mx(5).flex_none().flex().items_center().justify_center().rounded(5).text_color(t.muted)
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Nueva pestaña").accessibility_label("Nueva pestaña")
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))
        .child(svg("mods/workspace-chrome/plus.svg").size(15)))
      .child(div().flex_1())
      .child(div().id("tab-sessions").size(26).mx(5).flex_none().flex().items_center().justify_center().rounded(5).text_color(past ? t.foreground : t.muted).when(past, el => el.bg(t.selected))
        .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip("Sesiones anteriores (Ctrl+Mayús+H)").accessibility_label("Sesiones anteriores")
        .on_mouse_down("left", stop).on_click(toggleSessions).child(svg("mods/workspace-chrome/clock.svg").size(15)));
  }

  /** The tabs over the panel under the editor. */
  panel(t) {
    const view = panelView(), found = shared("vscode.problems"), count = (found?.errors ?? 0) + (found?.warnings ?? 0);
    const tab = (id, label, tip, badge) => h_flex().id(id).relative().h_full().px(10).gap(6).flex_none().items_center().cursor_pointer().text_color(view === id ? t.foreground : t.muted).hover(s => s.text_color(t.foreground))
      .tooltip(tip).on_click(() => openPanel(id)).child(label)
      .when(badge > 0, el => el.child(div().px(5).rounded(7).bg(t.selected).text_size(10.5).child(String(badge))))
      .when(view === id, el => el.child(div().absolute().left(10).right(10).bottom(0).h(1).bg(t.accent)));
    const button = (id, icon, tip, action) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_color(t.muted)
      .hover(s => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).accessibility_label(tip).on_click(action).child(svg(icon).size(13));
    return h_flex().size_full().min_w(0).pl(6).pr(8).gap(2).items_center().bg(t.background).text_size(12.5)
      .child(tab("panel-problems", "Problemas", "Problemas de ESLint (Ctrl+Mayús+M)", view === "panel-problems" ? count : 0)).child(tab("panel-shell", "Terminal", "Terminal de este space (Ctrl+ñ)", 0))
      .child(div().flex_1().min_w(0).px(8).truncate().text_color(t.dim).text_size(12).child(view === "panel-problems" ? found?.text ?? "" : ""))
      .when(view === "panel-shell", el => el.child(button("panel-end", "mods/vscode-sessions/trash.svg", "Terminar esta terminal", endShell)))
      .child(button("panel-close", "mods/pane/close.svg", "Cerrar el panel", closePanel));
  }

  status(t) {
    const space = spaces().find(s => s.active);
    const here = focused();
    const pane = panes().find(p => p.pane === here?.pane);
    const editor = this.editor();
    const list = agents();
    const count = status => list.filter(a => a.status === status).length;
    const blocked = count("blocked"), working = count("working");
    const repo = this.repo.info, line = this.repo.line, found = shared("vscode.problems"), prettier = shared("vscode.prettier") === true;
    const item = (id, action) => h_flex().id(id).h_full().px(8).gap(5).flex_none().items_center().cursor_pointer().hover(s => s.bg(t.hover)).on_click(action);
    const icon = name => svg(`mods/workspace-chrome/${name}.svg`).size(13).flex_none();
    return h_flex().size_full().items_center().bg(t.raised).text_size(12).text_color(t.foreground)
      .child(item("status-machine", () => pickView("explorer")).px(10).bg(t.border).child(icon(space?.machine ? "server" : "monitor")).child(space?.machine ?? "Este ordenador"))
      .when(Boolean(repo), el => el.child(item("status-branch", () => openOverlay({ mod: "vscode-branch", kind: "popup", at: "pointer", width: 460, height: 400, props: { root: repo.root, on: repo.on } })).tooltip(`Cambiar la rama de ${repo.root}`)
        .child(icon("branch")).child(div().text_color(t.muted).child(repo.root.split("/").pop())).child(div().max_w(260).truncate().child(repo.branch))))
      .child(item("status-agents", () => pickView("explorer")).child(icon("layers"))
        .child(`${list.length} ${list.length === 1 ? "agente" : "agentes"}${working ? `, ${working} trabajando` : ""}`))
      .when(blocked > 0, el => el.child(h_flex().id("status-blocked").h_full().px(8).gap(6).flex_none().items_center().cursor_pointer().bg(t.blocked).text_color("#ffffff").hover(s => s.opacity(0.85)).tooltip("Ir al agente que espera tu respuesta").on_click(answer)
        .child(div().size(7).rounded(4).bg("#ffffff")).child(blocked === 1 ? "1 agente te necesita" : `${blocked} agentes te necesitan`)))
      .child(item("status-shell", () => togglePanel("panel-shell")).tooltip("Terminal bajo el editor (Ctrl+ñ)").child(icon("terminal")).child("Terminal"))
      .child(div().flex_1())
      .when(Boolean(line), el => el.child(item("status-blame", () => { if (line.hash && this.repo.info) openFile(inCommit(line.hash, `${this.repo.info.root}/${line.path}`)); }).flex_initial().min_w(0).text_color(t.muted)
        .tooltip(line.hash ? `${line.hash}\n${line.subject}\nClic para ver qué cambió` : "Esta línea no está en ningún commit").child(div().min_w(0).truncate().child(line.text))))
      .when(Boolean(editor?.code && editor.plain), el => el.child(item("status-plain", () => { const view = globalThis[Symbol.for("vscode.editorView")]; view?.queue(cx => view.command("color", cx)); }).tooltip("Los archivos muy largos se abren sin colores para que escribir vaya fluido. Clic para ponerlos.").child("Sin colores")))
      .when(Boolean(editor?.code), el => el
        .child(item("status-problems", () => togglePanel("panel-problems")).tooltip("Problemas de ESLint en este archivo (Ctrl+Mayús+M)").child(found?.errors == null || panelView() !== "panel-problems" ? "Problemas"
          : found.errors || found.warnings ? [found.errors && `${found.errors} ${found.errors === 1 ? "error" : "errores"}`, found.warnings && `${found.warnings} ${found.warnings === 1 ? "aviso" : "avisos"}`].filter(Boolean).join(", ") : "Sin problemas"))
        .child(item("status-prettier", () => { keepKeyboard(editor); setShared("vscode.prettier", !prettier); }).tooltip(prettier ? "Al guardar se da formato con el Prettier del proyecto. Clic para desactivarlo." : "Clic para dar formato con el Prettier del proyecto al guardar.")
          .text_color(prettier ? t.foreground : t.muted).child(prettier ? "Prettier: sí" : "Prettier: no")))
      .when(Boolean(typesLabel(editor)), el => { const off = typesLabel(editor) === "TypeScript: no"; return el.child(item("status-types", () => { keepKeyboard(editor); const view = globalThis[Symbol.for("vscode.editorView")]; view?.queue(cx => { cx.spawn(cx => view.command("types", cx)); }); })
        .tooltip(off ? "Servidor de TypeScript cerrado. Se abre solo con F12, Mayús+F12 o Ctrl+Espacio. Clic para abrirlo ya." : "Memoria del servidor de TypeScript. Clic para cerrarlo ahora. Se cierra solo tras 10 minutos sin usarlo.").text_color(off ? t.muted : t.foreground).child(typesLabel(editor))); })
      .when(Boolean(editor?.code), el => el.children([this.at ?? this.cursor(), editor.indent.tabs ? "Tabuladores" : `Espacios: ${editor.indent.size}`, "UTF-8", editor.crlf ? "CRLF" : "LF", editor.file.split(".").pop().toUpperCase().slice(0, 12)]
        .filter(Boolean).map(text => div().px(8).flex_none().child(text))))
      .when(!editor?.code && Boolean(pane?.cwd), el => el.child(div().px(8).min_w(0).truncate().text_color(t.muted).child(pane.cwd)))
      .when(!editor?.code && Boolean(pane?.program?.name), el => el.child(div().px(10).flex_none().child(pane.program.name)));
  }

  render(cx) {
    const t = theme();
    if (this.worktrees) return this.worktrees.render(t, cx);
    const part = props()?.part;
    if (part === "title") return this.title(t);
    if (part === "activity") return this.activity(t);
    if (part === "tabs") return this.tabs(t);
    if (part === "panel") return this.panel(t);
    if (part === "shell") return div().size_full().px(14).py(8).bg(t.background).text_size(12.5).text_color(t.dim).child(shared("vscode.shell") ?? "");
    return this.status(t);
  }
}
