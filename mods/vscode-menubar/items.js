import { spaces, panes, agents, focused, layout, run, home, shared, openOverlay, notify, pickFolder, pickFiles, readTextFile } from "herdr";
import { group, focusedGroup, openFile, activeDoc, describe } from "./open.js";

const find = (node, id) => node?.id === id ? node : (node?.children ?? []).reduce((found, child) => found ?? find(child, id), null);
const quote = (text) => /^[\w@%+=:,./-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`;
const RUNNERS = [[/\.[cm]?js$/, "node"], [/\.py$/, "python3"], [/\.(sh|bash)$/, "bash"], [/\.[cm]?tsx?$/, "npx tsx"], [/\.rb$/, "ruby"], [/\.go$/, "go run"], [/\.php$/, "php"]];

/** The folder of the last terminal used in the space. */
function folder(space) {
  const all = panes(), last = globalThis[Symbol.for("vscode.anchor")]?.get(space?.id), tabs = new Set((space?.tabs ?? []).map(x => x.id));
  return (all.find(p => p.pane === last && p.cwd) ?? all.find(p => tabs.has(p.tab) && p.cwd))?.cwd || space?.folder || home();
}

/** The scripts of the closest package.json to the open file or the space: { dir, tool, names }, or null. */
export async function scripts() {
  const space = spaces().find(s => s.active);
  if (!space || space.machine) return null;
  const doc = activeDoc();
  for (const from of [doc?.file && doc.file.slice(0, doc.file.lastIndexOf("/")), folder(space)].filter(Boolean)) {
    for (let dir = from; dir && dir !== home(); dir = dir.slice(0, dir.lastIndexOf("/"))) {
      const text = await readTextFile(`${dir}/package.json`).catch(() => null);
      if (text === null) continue;
      let names = [];
      try { names = Object.keys(JSON.parse(text).scripts ?? {}); } catch {}
      if (!names.length) continue;
      let tool = "npm";
      for (let up = dir; up; up = up.slice(0, up.lastIndexOf("/"))) {
        const [yarn, pnpm, npm] = await Promise.all(["yarn.lock", "pnpm-lock.yaml", "package-lock.json"].map(f => readTextFile(`${up}/${f}`).then(x => x !== null, () => true)));
        if (yarn || pnpm || npm) { tool = yarn ? "yarn" : pnpm ? "pnpm" : "npm"; break; }
      }
      return { dir, tool, names };
    }
  }
  return null;
}

/** Runs a line in the terminal under the editor, opening it first. */
function inShell(text, dir) {
  globalThis[Symbol.for("vscode.shellRun")] = { text, dir, at: Date.now() };
  run("layout.select", { stack: "panel-views", child: "panel-shell" });
  run("layout.show", { id: "panel" });
}

/**
 * The menus: { label, items }, where an item is { id, label, hint, checked, off, run(cx) }, or null for a line.
 * @param editor Whether the keyboard was in the editor when the menu opened.
 * @param found What scripts() found, undefined while it looks.
 */
export function menus(editor, found) {
  const root = layout(), space = spaces().find(s => s.active), local = Boolean(space) && !space.machine, view = globalThis[Symbol.for("vscode.editorView")], doc = activeDoc();
  const code = Boolean(doc?.code), write = code && !doc.readonly, id = space && focusedGroup(space.id), now = id ? group(id) : { files: [] };
  const shown = node => Boolean(find(root, node)) && !find(root, node).hidden, side = shown("sidebar") ? find(root, "side-views")?.active : null, panel = shown("panel") ? find(root, "panel-views")?.active : null;
  const cmd = (name, args) => () => run(name, args);
  const edit = (id, label, hint, on = write) => ({ id, label, hint, off: !on, run: cx => view?.command(id, cx) });
  const chrome = (command) => () => run(`vscode-chrome.${command}`);
  const look = (child) => () => { run("layout.select", { stack: "side-views", child }); if (!shown("sidebar")) run("layout.show", { id: "sidebar" }); };
  const add = kind => () => openOverlay({ mod: "vscode-files", kind: "dialog", width: 460, height: 190, props: { name: { kind, folder: globalThis[Symbol.for("vscode.filesView")]?.root ?? folder(space), on: space?.machine ?? null } } });
  const file = code && describe(now.active ?? "").kind === "file" ? doc.file : null, runner = file && doc.on === null ? RUNNERS.find(([pattern]) => pattern.test(file))?.[1] : null;
  const picked = code ? doc.code.value().slice(doc.code.selected_range().start, doc.code.selected_range().end) : "", waiting = agents().find(a => a.status === "blocked");
  const active = { id: "file", label: "Ejecutar el archivo activo", off: !runner, run: async cx => { if (doc.dirty && !await doc.save(cx)) return; inShell(`${runner} ${quote(file.split("/").pop())}`, file.slice(0, file.lastIndexOf("/"))); } };
  return [
    { label: "Archivo", items: [
      { id: "new", label: "Nuevo archivo...", off: !space, run: add("file") }, { id: "newfolder", label: "Nueva carpeta...", off: !space, run: add("folder") }, { id: "space", label: "Nuevo space", hint: "Ctrl+Mayús+N", run: cmd("space.new") },
      null,
      { id: "open", label: "Abrir archivo...", off: !local, run: async () => { for (const path of await pickFiles({ multiple: true, prompt: "Abrir" }) ?? []) openFile(path, true); } },
      { id: "folder", label: "Abrir carpeta...", run: async () => { const path = await pickFolder({ prompt: "Abrir" }); if (path) run("space.new", { name: path.split("/").pop(), folder: path, machine: "" }); } },
      { id: "import", label: "Abrir workspace de VS Code...", hint: "Ctrl+Mayús+I", run: cmd("mod.open", { name: "vscode-import" }) },
      edit("reopen", "Volver a abrir el editor cerrado", "Ctrl+Mayús+T", Boolean(space && shared("vscode.closed")?.[space.id]?.length)),
      null,
      edit("save", "Guardar", "Ctrl+S"), edit("saveas", "Guardar como...", "Ctrl+Mayús+S", code && doc.on === null), edit("saveall", "Guardar todo", "", Object.keys(shared("vscode.dirty") ?? {}).length > 0),
      null,
      { id: "settings", label: "Ajustes", hint: "Ctrl+,", run: cmd("app.settings") }, { ...edit("prettier", "Dar formato al guardar", "", true), checked: shared("vscode.prettier") === true },
      null,
      edit("revert", "Revertir archivo", "", write && doc.dirty), edit("close", "Cerrar editor", "Ctrl+W", Boolean(now.active)), { id: "closespace", label: "Cerrar el space...", off: !space, run: cmd("space.close") },
      null,
      { id: "quit", label: "Salir", run: cmd("app.quit") },
    ] },
    { label: "Editar", items: [
      edit("undo", "Deshacer", "Ctrl+Z", write && doc.history?.back.length > 0), edit("redo", "Rehacer", "Ctrl+Mayús+Z", write && doc.history?.ahead.length > 0),
      null,
      edit("cut", "Cortar", "Ctrl+X", editor && write),
      editor && code ? edit("copy", "Copiar", "Ctrl+C", true) : { id: "copy", label: "Copiar", hint: "Ctrl+Mayús+C", off: !focused()?.selection, run: cmd("terminal.copy") },
      editor && code ? edit("paste", "Pegar", "Ctrl+V") : { id: "paste", label: "Pegar", hint: "Ctrl+Mayús+V", off: !focused()?.terminal, run: cmd("terminal.paste") },
      null,
      edit("find", "Buscar", "Ctrl+F", code), edit("replace", "Reemplazar", "Ctrl+H"),
      null,
      { id: "search", label: "Buscar en archivos", hint: "Ctrl+Mayús+F", run: chrome("search") }, { id: "replaceall", label: "Reemplazar en archivos", run: chrome("replace") },
      null,
      edit("comment", "Alternar comentario de línea", "Ctrl+Mayús+7"), edit("format", "Dar formato al documento", "", write && doc.on === null), edit("suggest", "Sugerencias", "Ctrl+Espacio"),
    ] },
    { label: "Selección", items: [
      edit("selectall", "Seleccionar todo", "Ctrl+A", code), edit("selectline", "Seleccionar la línea", "Ctrl+L", code),
      null,
      edit("copyup", "Copiar línea arriba", "Mayús+Alt+↑"), edit("copydown", "Copiar línea abajo", "Mayús+Alt+↓"), edit("lineup", "Mover línea hacia arriba", "Alt+↑"), edit("linedown", "Mover línea hacia abajo", "Alt+↓"),
      null,
      edit("duplicate", "Duplicar selección", ""), edit("deleteline", "Eliminar línea", "Ctrl+Mayús+K"),
    ] },
    { label: "Ver", items: [
      { id: "palette", label: "Paleta de comandos...", hint: "Ctrl+Mayús+P", run: cmd("app.palette") },
      null,
      { id: "explorer", label: "Explorador", checked: side === "explorer", run: look("explorer") }, { id: "searchview", label: "Buscar", hint: "Ctrl+Mayús+F", checked: side === "search", run: chrome("search") }, { id: "scm", label: "Control de código", checked: side === "scm", run: look("scm") },
      null,
      { id: "problems", label: "Problemas", hint: "Ctrl+Mayús+M", checked: panel === "panel-problems", run: chrome("problems") }, { id: "terminal", label: "Terminal", hint: "Ctrl+ñ", checked: panel === "panel-shell", run: chrome("terminal") },
      { id: "sessions", label: "Sesiones de Claude", hint: "Ctrl+Mayús+H", checked: shown("agent-panel") && find(root, "agent-views")?.active === "sessions", run: chrome("sessions") },
      null,
      { id: "sidebar", label: "Barra lateral", hint: "Ctrl+Mayús+B", checked: shown("sidebar"), run: cmd("layout.toggle", { id: "sidebar" }) }, { id: "agentpanel", label: "Panel de agentes", checked: shown("agent-panel"), run: cmd("layout.toggle", { id: "agent-panel" }) },
      { ...edit("wrap", "Ajuste de línea", "Alt+Z", code), checked: Boolean(view?.wrapping) }, edit("split", "Dividir el editor", "Ctrl+\\", Boolean(now.active)),
      null,
      { id: "zoomin", label: "Acercar", hint: "Ctrl++", run: cmd("app.zoom_in") }, { id: "zoomout", label: "Alejar", hint: "Ctrl+-", run: cmd("app.zoom_out") }, { id: "zoomreset", label: "Restablecer el zoom", hint: "Ctrl+0", run: cmd("app.zoom_reset") },
    ] },
    { label: "Ir", items: [
      edit("goback", "Atrás", "Alt+←", Boolean(space && view?.trail?.can(space, -1))), edit("goforward", "Adelante", "Alt+→", Boolean(space && view?.trail?.can(space, 1))),
      null,
      { id: "gofile", label: "Ir al archivo...", hint: "Ctrl+P", run: cmd("mod.open", { name: "vscode-quickopen" }) }, edit("line", "Ir a la línea...", "Ctrl+G", code), edit("definition", "Ir a la definición", "F12", code), edit("references", "Ir a las referencias", "Mayús+F12", code), edit("info", "Mostrar el tipo y la documentación", "Ctrl+K Ctrl+I", code),
      null,
      edit("next", "Editor siguiente", "Ctrl+Tab", now.files.length > 1), edit("previous", "Editor anterior", "Ctrl+Mayús+Tab", now.files.length > 1),
      null,
      { id: "nextspace", label: "Space siguiente", hint: "Ctrl+Mayús+AvPág", off: spaces().length < 2, run: () => run("vscode-chrome.space-next") }, { id: "prevspace", label: "Space anterior", hint: "Ctrl+Mayús+RePág", off: spaces().length < 2, run: () => run("vscode-chrome.space-previous") },
      null,
      { id: "nextagent", label: "Agente siguiente", off: !agents().length, run: cmd("agent.next") }, { id: "waiting", label: "Ir al agente que te necesita", off: !waiting, run: chrome("answer") },
    ] },
    { label: "Ejecutar", items: [
      active,
      null,
      ...(found ? found.names.map(name => ({ id: `script-${name}`, label: name, hint: `${found.tool} run`, run: () => inShell(`${found.tool} run ${quote(name)}`, found.dir) }))
        : [{ id: "noscripts", label: found === undefined ? "Buscando los scripts..." : "No hay scripts de package.json", off: true }]),
    ] },
    { label: "Terminal", items: [
      { id: "shell", label: "Terminal bajo el editor", hint: "Ctrl+ñ", checked: panel === "panel-shell", off: !local, run: chrome("terminal") }, { id: "tab", label: "Nueva pestaña de terminal", hint: "Ctrl+Mayús+T", run: cmd("tab.new") },
      { id: "splitright", label: "Dividir a la derecha", hint: "Ctrl+Mayús+O", off: !focused()?.pane, run: cmd("pane.split", { direction: "right" }) }, { id: "splitdown", label: "Dividir hacia abajo", hint: "Ctrl+Mayús+E", off: !focused()?.pane, run: cmd("pane.split", { direction: "down" }) },
      null,
      active, { id: "selection", label: "Ejecutar el texto seleccionado", off: !picked.trim() || !local, run: () => inShell(picked.replace(/\n+$/, "")) },
      null,
      { id: "find", label: "Buscar en la terminal", off: !focused()?.terminal, run: cmd("terminal.search") }, { id: "end", label: "Terminar la terminal bajo el editor", off: panel !== "panel-shell", run: chrome("endshell") },
    ] },
    { label: "Ayuda", items: [
      { id: "welcome", label: "Te damos la bienvenida", run: cmd("app.welcome") }, { id: "commands", label: "Mostrar todos los comandos", hint: "Ctrl+Mayús+P", run: cmd("app.palette") }, { id: "keys", label: "Métodos abreviados de teclado", hint: "Ctrl+Mayús+?", run: cmd("app.help") },
      null,
      { id: "news", label: "Novedades de Herdr", run: cmd("app.whats_new") }, { id: "feedback", label: "Enviar comentarios", run: cmd("app.feedback") },
      null,
      { id: "updates", label: "Buscar actualizaciones...", run: cmd("app.check_updates") },
    ] },
  ];
}
