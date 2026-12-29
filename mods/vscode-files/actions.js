import { exec, run, shared, setShared, spaces, panes, agents, notify, openOverlay } from "herdr";
import { openAside, openFile, compare, renamed, group, update, fileKey, remember, closeFile, otherSide } from "./open.js";

export const base = path => path.split("/").pop();
export const parent = path => path.slice(0, path.lastIndexOf("/")) || "/";
const say = (title, body, level = "warning") => { notify({ title, body, level }); };

/** Runs a command and rejects with what it printed when it fails. */
async function must(command, args, options) {
  const r = await exec(command, args, options);
  if (r.code !== 0) throw new Error(r.stderr.trim() || `${command}: ${r.code}`);
  return r.stdout;
}

/** Starts a desktop program and lets it go. */
const launch = (...command) => must("sh", ["-c", 'command -v "$1" >/dev/null || { echo "$1 no está instalado" >&2; exit 1; }; setsid -f "$@" >/dev/null 2>&1 </dev/null', "open", ...command]);

/** Shows a file in the system's file manager, selected when it can. */
async function reveal(path) {
  const uri = `file://${path.split("/").map(encodeURIComponent).join("/")}`.replace(/'/g, "%27");
  const r = await exec("gdbus", ["call", "--session", "--dest", "org.freedesktop.FileManager1", "--object-path", "/org/freedesktop/FileManager1", "--method", "org.freedesktop.FileManager1.ShowItems", `['${uri}']`, ""]).catch(() => null);
  if (r?.code !== 0) await launch("xdg-open", parent(path));
}

/** Rejects when a file, or one inside a folder, has unsaved changes in the editor. */
function mustBeSaved(path, on) {
  const key = `${on ?? ""}:${path}`;
  if (Object.keys(shared("vscode.dirty") ?? {}).some(k => k === key || k.startsWith(`${key}/`))) throw new Error("Tiene cambios sin guardar: guárdalos o descártalos antes.");
}

/** Sends a file or folder to the system's trash and closes its tabs. It's never deleted for good. */
export async function trash(path) {
  mustBeSaved(path, null);
  await must("gio", ["trash", "--", path], { timeout: 600000 });
  for (const id of Object.keys(shared("vscode.groups") ?? {})) for (const f of group(id).files) if (f === path || f.startsWith(`${path}/`)) closeFile(id, f);
  if (shared("vscode.clip")?.paths.includes(path)) setShared("vscode.clip", null);
  if (shared("vscode.compare")?.path === path) setShared("vscode.compare", null);
}

/** Moves without ever replacing something that's there. */
async function move(from, to, on) {
  mustBeSaved(from, on);
  await must("sh", ["-c", 'if [ -e "$2" ] || [ -L "$2" ]; then echo "Ya existe ${2##*/}" >&2; exit 1; fi; mv -nT -- "$1" "$2" && [ ! -e "$1" ]', "move", from, to], { on, timeout: 600000 });
  renamed(from, to);
}

/** Renames in place; the name can't leave the folder. */
export async function rename(from, name, on) {
  const next = name.trim();
  if (!next || next === base(from)) return null;
  if (next.includes("/") || next === "." || next === "..") throw new Error("El nombre no puede contener «/».");
  const to = `${parent(from) === "/" ? "" : parent(from)}/${next}`;
  await move(from, to, on);
  return to;
}

const inside = (path, folder) => path === folder || path.startsWith(`${folder}/`);

/** Leaves out what's already inside another one of the list. */
export const outermost = paths => paths.filter(p => !paths.some(q => q !== p && inside(p, q)));

/** Does something with each item, and rejects at the end with what failed. */
export async function each(paths, work) {
  const failed = [];
  for (const path of paths) try { await work(path); } catch (error) { failed.push(`${base(path)}: ${error?.message ?? error}`); }
  if (failed.length) throw new Error(failed.length === paths.length && failed.length === 1 ? failed[0] : `${failed.length} de ${paths.length} no se han podido completar. ${failed.join(" · ")}`);
}

/** Moves items to a folder. */
export const moveInto = (paths, folder, on) => each(outermost(paths).filter(p => parent(p) !== folder), async path => {
  if (inside(folder, path)) throw new Error("No se puede mover una carpeta dentro de sí misma.");
  await move(path, `${folder === "/" ? "" : folder}/${base(path)}`, on);
});

/** Puts the cut or copied items in a folder. A copy next to its original gets another name. */
export async function paste(folder, on) {
  const clip = shared("vscode.clip");
  if (!clip) return;
  if (clip.on !== on) throw new Error("Lo copiado está en otro ordenador.");
  if (clip.cut) {
    setShared("vscode.clip", null);
    return moveInto(clip.paths, folder, on);
  }
  await each(outermost(clip.paths), async path => {
    if (inside(folder, path)) throw new Error("No se puede pegar una carpeta dentro de sí misma.");
    const name = base(path), dot = name.lastIndexOf(".") > 0 ? name.lastIndexOf(".") : name.length;
    await must("sh", ["-c", 'n=0; to="$2/$3$4"; while [ -e "$to" ] || [ -L "$to" ]; do n=$((n+1)); [ $n -gt 99 ] && exit 1; if [ $n = 1 ]; then to="$2/$3 copy$4"; else to="$2/$3 copy $n$4"; fi; done; cp -anT -- "$1" "$to"',
      "copy", path, folder, name.slice(0, dot), name.slice(dot)], { on, timeout: 600000 });
  });
}

/** Creates an empty file or a folder, with the folders in between when the name has "/". */
export async function create(folder, name, dir, on) {
  const parts = name.trim().replace(/\/+$/, "").split("/");
  if (parts.some(p => !p.trim() || p === "." || p === "..")) throw new Error("Ese nombre no es válido.");
  const path = `${folder}/${parts.join("/")}`;
  await must("sh", ["-c", 'if [ -e "$1" ] || [ -L "$1" ]; then echo "Ya existe ${1##*/}" >&2; exit 1; fi; if [ "$2" = dir ]; then mkdir -p -- "$1"; else mkdir -p -- "$(dirname -- "$1")" && (set -C; : > "$1"); fi', "create", path, dir ? "dir" : "file"], { on });
  return path;
}

/** The agent a file is mentioned to: the one in the panel or, with `claude`, a Claude Code one. */
function agentFor(claude) {
  const space = spaces().find(s => s.active), tab = space?.tabs?.find(x => x.active)?.id;
  const all = agents().filter(a => a.space === space?.id && (!claude || /claude/i.test(`${a.app} ${a.program?.key}`)));
  const last = globalThis[Symbol.for("vscode.anchor")]?.get(space?.id);
  return all.find(a => a.pane === last) ?? all.find(a => a.tab === tab) ?? all[0];
}

/** Types "@path " in an agent's prompt, without sending it. */
export async function mention(paths, root, claude, cx) {
  const agent = agentFor(claude);
  if (!agent) throw new Error(claude ? "No hay ningún Claude Code abierto en este espacio." : "No hay ningún agente abierto en este espacio.");
  if (agent.status === "blocked") throw new Error("El agente espera una respuesta: contéstale antes.");
  const cwd = panes().find(p => p.pane === agent.pane)?.cwd ?? root;
  const text = paths.map(path => path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path).map(p => /\s/.test(p) ? `@"${p}" ` : `@${p} `).join("");
  run("pane.focus", { pane: agent.pane });
  await cx.sleep(150);
  if (/^[\x20-\x7e]+$/.test(text)) {
    for (const c of text) run("terminal.send_key", { keys: c === " " ? "space" : c, terminal: agent.address });
    return;
  }
  // Keys only cover ASCII: paste the rest, and give the clipboard its text back.
  const before = cx.read_from_clipboard();
  cx.write_to_clipboard(text);
  if (cx.read_from_clipboard() !== text) throw new Error("No se ha podido usar el portapapeles: vuelve a intentarlo con la ventana de Herdr activa.");
  run("terminal.paste");
  await cx.sleep(500);
  if (before !== undefined && cx.read_from_clipboard() === text) cx.write_to_clipboard(before);
}

/** Closes other tabs of a group, or only those to the right. The ones with unsaved changes stay open. */
export function closeOthers({ id, file }, right, on) {
  const now = group(id), at = now.files.indexOf(file), dirty = shared("vscode.dirty") ?? {};
  if (at < 0) return;
  const asked = now.files.filter((f, i) => right ? i > at : i !== at), kept = asked.filter(f => dirty[fileKey(f, on)] && !group(otherSide(id)).files.includes(f));
  remember(id, asked.filter(f => !kept.includes(f)));
  const files = now.files.filter(f => !asked.includes(f) || kept.includes(f));
  update(id, { files, active: files.includes(now.active) ? now.active : file, preview: files.includes(now.preview) ? now.preview : null });
  tellKept(kept);
}

/** Closes every tab of a group, except the ones with unsaved changes. */
export function closeAll(id, on) {
  const dirty = shared("vscode.dirty") ?? {}, { files } = group(id), kept = files.filter(f => dirty[fileKey(f, on)] && !group(otherSide(id)).files.includes(f));
  for (const f of files) if (!kept.includes(f)) closeFile(id, f);
  tellKept(kept);
}

/** Says which tabs stayed open for their unsaved changes. */
function tellKept(kept) {
  if (kept.length) say(kept.length === 1 ? "Una pestaña sigue abierta" : `${kept.length} pestañas siguen abiertas`, `Con cambios sin guardar: ${kept.map(base).join(", ")}`);
}

/** What the menu offers for a file or folder, or for several: { id, label, hint, run(cx) }, with null between groups. */
export function menuFor({ path, dir, root, on, tab, paths = [path] }) {
  const local = on === null, one = paths.length === 1, picked = shared("vscode.compare"), clip = shared("vscode.clip"), folder = dir ? path : parent(path);
  const put = cut => () => setShared("vscode.clip", { paths, on, cut });
  const short = p => p.startsWith(`${root}/`) ? p.slice(root.length + 1) : p;
  const tabs = tab ? group(tab.id).files : [], at = tabs.indexOf(tab?.file);
  const add = kind => () => openOverlay({ mod: "vscode-files", kind: "dialog", width: 460, height: 190, props: { name: { kind, folder, on } } });
  return [
    tab && { id: "close", label: "Cerrar", run: () => globalThis[Symbol.for("vscode.editorView")]?.close_file({ machine: on }, tab.id, tab.file) },
    tabs.length > 1 && { id: "others", label: "Cerrar otras", run: () => closeOthers(tab, false, on) },
    at >= 0 && at < tabs.length - 1 && { id: "right", label: "Cerrar las de la derecha", run: () => closeOthers(tab, true, on) },
    tab && { id: "all", label: "Cerrar todas", run: () => closeAll(tab.id, on) },
    null,
    one && !tab && { id: "newfile", label: "Nuevo archivo...", run: add("file") },
    one && !tab && { id: "newfolder", label: "Nueva carpeta...", run: add("folder") },
    null,
    one && !dir && { id: "side", label: "Abrir en el lateral", hint: "Ctrl+Intro", run: () => openAside(path) },
    one && local && { id: "reveal", label: "Abrir carpeta contenedora", hint: "Alt+Ctrl+R", run: () => reveal(path) },
    one && !dir && local && { id: "with", label: "Abrir con...", run: () => openOverlay({ mod: "vscode-files", kind: "popup", at: "pointer", width: 260, props: { menu: { path, dir, root, on, page: "with" } } }) },
    one && { id: "terminal", label: "Abrir en terminal integrado", run: () => run("terminal.open", { folder, place: "tab" }) },
    null,
    one && !dir && picked && picked.on === on && picked.path !== path && { id: "compare", label: `Comparar con «${base(picked.path)}»`, run: () => openFile(compare(picked.path, path), true) },
    one && !dir && { id: "pick", label: "Seleccionar para comparar", run: () => setShared("vscode.compare", { path, on }) },
    one && !dir && { id: "timeline", label: "Abrir línea de tiempo", run: () => { setShared("vscode.timeline", path); run("layout.show", { id: "timeline" }); run("layout.select", { stack: "side-views", child: "explorer" }); run("layout.show", { id: "sidebar" }); } },
    null,
    { id: "chat", label: one ? `Agregar ${dir ? "carpeta" : "archivo"} al chat` : `Agregar ${paths.length} elementos al chat`, run: cx => mention(paths, root, false, cx) },
    { id: "claude", label: "Claude Code: Add to Chat", run: cx => mention(paths, root, true, cx) },
    null,
    { id: "cut", label: "Cortar", hint: "Ctrl+X", run: put(true) },
    { id: "copy", label: "Copiar", hint: "Ctrl+C", run: put(false) },
    clip && { id: "paste", label: "Pegar", hint: "Ctrl+V", run: () => paste(folder, on) },
    null,
    { id: "path", label: one ? "Copiar ruta de acceso" : "Copiar rutas de acceso", hint: "Alt+Ctrl+C", run: cx => cx.write_to_clipboard(paths.join("\n")) },
    { id: "relative", label: one ? "Copiar ruta de acceso relativa" : "Copiar rutas de acceso relativas", hint: "Alt+Ctrl+Mayús+C", run: cx => cx.write_to_clipboard(paths.map(short).join("\n")) },
    null,
    one && { id: "rename", label: "Cambiar nombre...", hint: "F2", run: () => tab ? openOverlay({ mod: "vscode-files", kind: "dialog", width: 460, height: 170, props: { name: { kind: "rename", path, on } } }) : setShared("vscode.rename", { path, at: Date.now() }) },
    local && { id: "delete", label: one ? "Eliminar" : `Eliminar ${paths.length} elementos`, hint: "Supr", run: () => { for (const p of paths) mustBeSaved(p, null); openOverlay({ mod: "vscode-files", kind: "dialog", width: 460, height: 170, props: { ask: { kind: "trash", paths, dir } } }); } },
  ].filter(x => x !== false && x !== undefined).map(x => x && tab ? { ...x, hint: null } : x);
}

/** The programs "Open with" offers. */
export const programsFor = path => [
  { id: "herdr", label: "Editor de Herdr", run: () => openFile(path, true) },
  { id: "code", label: "Visual Studio Code", run: () => launch("code", path) },
  { id: "system", label: "Aplicación predeterminada", run: () => launch("xdg-open", path) },
];

/** Runs an action and shows what went wrong, if anything did. */
export function perform(item, cx) {
  cx.spawn(async cx => {
    try { await item.run(cx); } catch (error) { say(item.label ?? "No se ha podido hacer", String(error?.message ?? error).slice(0, 300)); }
  });
}

/** The action for a key pressed in the file list, or null. */
export function actionFor(e) {
  const { control, alt, shift } = e.modifiers, key = e.key.toLowerCase();
  if (control && alt) return key === "c" ? (shift ? "relative" : "path") : key === "r" && !shift ? "reveal" : null;
  if (key === "delete" && !control && !alt && !shift) return "delete";
  if (control && !shift) return { enter: "side", x: "cut", c: "copy", v: "paste" }[key] ?? null;
  return null;
}
