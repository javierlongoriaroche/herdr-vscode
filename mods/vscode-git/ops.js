import { exec, notify, run, setShared, shared, pickFolder, openOverlay } from "herdr";
import { ask } from "./ask.js";
import { branches, busyAgent } from "./branches.js";

/** What Git was asked and what it said, the oldest first. */
export const log = globalThis[Symbol.for("vscode.gitLog")] ??= [];

const STATE = `
b=$(git symbolic-ref --short -q HEAD); u=$(git rev-parse --abbrev-ref '@{u}' 2>/dev/null)
printf 'branch %s\\nupstream %s\\n' "$b" "$u"
[ -n "$u" ] && printf 'counts %s\\n' "$(git rev-list --left-right --count 'HEAD...@{u}' | tr '\\t' ' ')"
[ -n "$b" ] && printf 'remote %s\\n' "$(git config "branch.$b.remote")"
git rev-parse -q --verify HEAD >/dev/null && echo 'head 1'
git remote | sed 's/^/remotes /'
git diff --cached --quiet || echo 'staged 1'
for x in MERGE_HEAD rebase-merge rebase-apply CHERRY_PICK_HEAD; do [ -e "$(git rev-parse --git-path $x)" ] && echo "doing $x"; done
echo "stashes $(git stash list | wc -l)"`;

/** Where a repo is now: { branch, upstream, ahead, behind, remote, remotes, head, staged, doing, stashes }. */
export async function stateOf({ root, on }) {
  const r = await exec("sh", ["-c", STATE], { cwd: root, on }), s = { branch: "", upstream: "", ahead: 0, behind: 0, remote: "", remotes: [], head: false, staged: false, doing: null, stashes: 0 };
  for (const line of r.stdout.split("\n")) {
    const cut = line.indexOf(" "), word = line.slice(0, cut), rest = line.slice(cut + 1);
    if (word === "remotes") s.remotes.push(rest);
    else if (word === "counts") [s.ahead, s.behind] = rest.split(" ").map(Number);
    else if (word === "stashes") s.stashes = Number(rest);
    else if (word === "doing") s.doing = rest.startsWith("rebase") ? "rebase" : rest === "MERGE_HEAD" ? "merge" : "cherry-pick";
    else if (word === "head" || word === "staged") s[word] = true;
    else if (word in s) s[word] = rest;
  }
  return s;
}

const NAMES = { rebase: "la fusión mediante cambio de base", merge: "la fusión", "cherry-pick": "el cherry-pick" };
const base = path => path.split("/").filter(Boolean).pop() ?? path;
const changes = () => globalThis[Symbol.for("vscode.changesView")];

/** Runs Git without ever waiting for a password or an editor, and keeps what it said. */
async function git({ root, on }, args) {
  const started = Date.now(), entry = { at: started, root, args, out: "", code: null };
  log.push(entry);
  if (log.length > 200) log.shift();
  try {
    const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "GIT_EDITOR=true", "GIT_MERGE_AUTOEDIT=no", "git", ...args], { cwd: root, on, timeout: 600000 });
    entry.out = [r.stdout, r.stderr].map(x => x.trim()).filter(Boolean).join("\n").replace(/(:\/\/)[^/@\s]+@/g, "$1").slice(-20000);
    entry.code = r.code;
  } catch (error) { entry.out = String(error?.message ?? error); entry.code = -1; }
  entry.ms = Date.now() - started;
  if (entry.code !== 0) throw new Error(entry.out || "Git no ha dicho por qué.");
  return entry.out;
}

/** Stops when changing the files on disk could lose work: unsaved files, or an agent at work that the person doesn't want to disturb. */
async function careful(cx, at) {
  if (Object.keys(shared("vscode.dirty") ?? {}).some(k => k.startsWith(`${at.on ?? ""}:${at.root}/`))) throw new Error("Hay archivos sin guardar en el editor. Guárdalos antes.");
  return !busyAgent(at.root, at.on) || Boolean(await ask(cx, { kind: "confirm", title: "Hay un agente trabajando aquí", body: "Esto cambia los archivos con los que está trabajando.", go: "Continuar" }));
}

const confirm = (cx, title, body, go) => ask(cx, { kind: "confirm", title, body, go });
const text = async (cx, title, more = {}) => { const answer = await ask(cx, { kind: "text", title, go: "Aceptar", ...more }); return typeof answer === "string" ? answer.trim() : null; };
const pick = (cx, title, items, placeholder) => { if (!items.length) throw new Error("No hay nada que elegir."); return ask(cx, { kind: "pick", title, items, placeholder }); };

async function pickBranch(cx, at, title, keep = () => true) {
  const list = (await branches(at.root, at.on)).filter(keep);
  return (await pick(cx, title, list.map(b => ({ id: b.remote ? `${b.remote}/${b.name}` : b.name, label: b.name, hint: b.elsewhere ? "en otro worktree" : b.remote ?? (b.current ? "actual" : ""), icon: "git-branch", branch: b })), "Buscar una rama"))?.branch;
}

/** Every remote branch, also the ones that exist here too. */
async function pickRemoteBranch(cx, at, title) {
  const r = await exec("git", ["for-each-ref", "--sort=-committerdate", "--format=%(refname:lstrip=2)%09%(symref)", "refs/remotes"], { cwd: at.root, on: at.on }), s = await stateOf(at);
  const list = r.stdout.split("\n").map(l => l.split("\t")).filter(([name, link]) => name && !link).map(([name]) => ({ name, remote: s.remotes.filter(x => name.startsWith(`${x}/`)).sort((a, b) => b.length - a.length)[0] })).filter(b => b.remote);
  const got = await pick(cx, title, list.map(b => ({ id: b.name, label: b.name, hint: "", icon: "git-branch", branch: { remote: b.remote, name: b.name.slice(b.remote.length + 1) } })), "Buscar una rama remota");
  return got?.branch;
}

const pickRemote = async (cx, s, title) => s.remotes.length === 1 ? s.remotes[0] : (await pick(cx, title, s.remotes.map(id => ({ id, label: id }))))?.id;
async function pickStash(cx, at, title) {
  const r = await exec("git", ["stash", "list", "--format=%gd%x09%gs%x09%cr"], { cwd: at.root, on: at.on });
  return (await pick(cx, title, r.stdout.split("\n").filter(Boolean).map(l => l.split("\t")).map(([id, label, hint]) => ({ id, label, hint }))))?.id;
}
async function pickTag(cx, at, title) {
  const r = await exec("git", ["tag", "--sort=-creatordate"], { cwd: at.root, on: at.on });
  return (await pick(cx, title, r.stdout.split("\n").filter(Boolean).map(id => ({ id, label: id }))))?.id;
}
async function newName(cx, at, title, value = "") {
  const name = await text(cx, title, { value, placeholder: "nombre-de-la-rama" });
  if (!name) return null;
  if ((await exec("git", ["check-ref-format", "--branch", name], { cwd: at.root, on: at.on })).code !== 0) throw new Error(`«${name}» no sirve como nombre de rama.`);
  return name;
}

/** Pushes the branch to the remote branch of the same name, never to another it happens to follow. */
async function push(cx, at, more = []) {
  const s = await stateOf(at);
  if (!s.branch) throw new Error("No estás en ninguna rama.");
  if (!s.remotes.length) throw new Error("Este repositorio no tiene remotos. Añade uno en Remoto.");
  if (s.upstream && s.upstream === `${s.remote}/${s.branch}`) return git(at, ["push", ...more, s.remote, `${s.branch}:refs/heads/${s.branch}`]);
  const remote = await pickRemote(cx, s, "¿En qué remoto publicar la rama?");
  if (!remote || !await confirm(cx, `¿Publicar «${s.branch}» en ${remote}?`, "La rama todavía no está publicada con ese nombre.", "Publicar")) return null;
  return git(at, ["push", ...more, "-u", remote, `${s.branch}:refs/heads/${s.branch}`]);
}

async function pull(cx, at, more = []) {
  const s = await stateOf(at);
  if (!s.upstream) throw new Error("Esta rama no sigue a ninguna remota. Usa «Pull desde...».");
  return await careful(cx, at) ? git(at, ["pull", ...more]) : null;
}

/** Commits what's staged, or everything when nothing is. The message comes from the panel's box, or is asked for. */
async function commit(cx, at, which, amend) {
  const s = await stateOf(at), view = changes(), typed = view?.root === at.root && (view.on ?? null) === at.on ? view.message.trim() : "";
  if (which === "staged" && !s.staged && !amend) throw new Error("No hay cambios almacenados provisionalmente.");
  let message = typed;
  if (!message) {
    const old = amend ? (await exec("git", ["log", "-1", "--format=%B"], { cwd: at.root, on: at.on })).stdout.trim() : "";
    // The box holds one line, so a longer message stays as it is unless its first line changes.
    const first = old.split("\n")[0], answer = await text(cx, amend ? "Mensaje del commit corregido" : "Mensaje del commit", { value: first, placeholder: "Mensaje", go: "Commit" });
    if (!answer) return null;
    message = answer === first && old ? old : answer;
  }
  if (which === "all" || (which === "smart" && !s.staged)) await git(at, ["add", "-A"]);
  const out = await git(at, ["commit", ...(amend ? ["--amend"] : []), "-m", message]);
  if (typed) view.clear?.(typed);
  return out;
}

async function removeBranch(cx, at) {
  const b = await pickBranch(cx, at, "Eliminar una rama", b => !b.remote && !b.current && !b.elsewhere);
  if (!b || !await confirm(cx, `¿Eliminar la rama «${b.name}»?`, "Solo se borra en este ordenador.", "Eliminar")) return null;
  if ((await exec("git", ["merge-base", "--is-ancestor", `refs/heads/${b.name}`, "HEAD"], { cwd: at.root, on: at.on })).code === 0) return git(at, ["branch", "-D", b.name]);
  return await confirm(cx, `«${b.name}» tiene commits que no están en la rama actual`, "Si no están en otro sitio, se perderán.", "Eliminar igualmente") ? git(at, ["branch", "-D", b.name]) : null;
}

async function removeTree(cx, at) {
  const r = await exec("git", ["worktree", "list", "--porcelain"], { cwd: at.root, on: at.on });
  const trees = r.stdout.split("\n\n").filter(Boolean).slice(1).map(x => ({ path: /^worktree (.*)$/m.exec(x)?.[1], branch: /^branch refs\/heads\/(.*)$/m.exec(x)?.[1] ?? "sin rama" }));
  const main = /^worktree (.*)$/m.exec(r.stdout)?.[1];
  const got = await pick(cx, "Eliminar un árbol de trabajo", trees.map(x => ({ id: x.path, label: base(x.path), hint: x.branch })));
  if (!got || !await careful(cx, { root: got.id, on: at.on }) || !await confirm(cx, `¿Eliminar el árbol de trabajo «${got.label}»?`, `Se borra su carpeta, con los archivos que Git ignora (como .env). La rama ${got.hint} se conserva.`, "Eliminar")) return null;
  const out = await git({ root: main, on: at.on }, ["worktree", "remove", got.id]);
  if (shared("vscode.checkout")?.path === got.id) setShared("vscode.checkout", null);
  return out || " ";
}

async function clone(cx, at) {
  const url = await text(cx, "Clonar un repositorio", { placeholder: "https://github.com/usuario/repo.git", go: "Elegir carpeta" });
  if (!url) return null;
  const folder = await pickFolder({ prompt: "Clonar aquí" }), name = url.replace(/\/+$/, "").split(/[/:]/).pop().replace(/\.git$/, "");
  if (!folder) return null;
  await git({ root: folder, on: null }, ["clone", "--", url, name]);
  run("space.new", { name, folder: `${folder}/${name}`, machine: "" });
  return " ";
}

async function discard(cx, at) {
  if (!await careful(cx, at)) return null;
  const r = await exec("git", ["diff", "--name-only", "-z"], { cwd: at.root, on: at.on }), n = r.stdout.split("\0").filter(Boolean).length;
  if (!n) throw new Error("No hay cambios que descartar. Los archivos nuevos no se borran desde aquí.");
  return await confirm(cx, `¿Descartar los cambios de ${n} ${n === 1 ? "archivo" : "archivos"}?`, "No se puede deshacer. Los archivos nuevos y lo almacenado provisionalmente se conservan.", "Descartar") ? await git(at, ["restore", "--", ":/"]) || " " : null;
}

/** Discards one file's changes, from its row in the panel. */
export const discardFile = async (cx, at, path) => await careful(cx, at) && await confirm(cx, `¿Descartar los cambios de «${base(path)}»?`, "No se puede deshacer.", "Descartar") ? await git(at, ["restore", "--", `:(top,literal)${path}`]) || " " : null;
export const stageFile = (_cx, at, path) => git(at, ["add", "-A", "--", `:(top,literal)${path}`]);
export const unstageFile = async (_cx, at, path) => (await stateOf(at)).head ? git(at, ["reset", "-q", "--", `:(top,literal)${path}`]) : git(at, ["rm", "-q", "--cached", "--", `:(top,literal)${path}`]);

async function stash(cx, at, args, title) {
  if (!await careful(cx, at)) return null;
  const message = await text(cx, title, { placeholder: "Mensaje (opcional)", optional: true });
  return message === null ? null : git(at, ["stash", "push", ...args, ...(message ? ["-m", message] : [])]);
}
async function unstash(cx, at, verb, choose) {
  const id = choose ? await pickStash(cx, at, verb === "pop" ? "Extraer un stash" : "Aplicar un stash") : "stash@{0}";
  return id && await careful(cx, at) ? git(at, ["stash", verb, id]) : null;
}

/**
 * The source control menu: { id, label, run(cx), off, quiet } items, null for a line, and { label, items } for a submenu.
 * `run` answers what Git said, or null when the person changed their mind.
 * @param s What stateOf() found, or null while it looks.
 */
export function menu(at, s) {
  const none = !s, noRemote = none || !s.remotes.length, noHead = none || !s.head, noStash = none || !s.stashes, item = (id, label, run, off = none, quiet = false) => ({ id, label, run, off, quiet });
  const open = spec => async () => { openOverlay(spec); return null; };
  const pulls = item("pull", "Incorporar cambios", cx => pull(cx, at), noRemote), pushes = item("push", "Insertar", cx => push(cx, at), noRemote || noHead), fetches = item("fetch", "Capturar", () => git(at, ["fetch"]), noRemote);
  const checkout = item("checkout", "Desproteger en...", open({ mod: "vscode-branch", kind: "dialog", width: 460, height: 400, props: { root: at.root, on: at.on } }), noHead);
  const publish = item("publish", "Publicar rama...", cx => push(cx, at), noRemote || noHead || !s.branch || s.upstream === `${s.remote}/${s.branch}`);
  return [
    pulls, pushes, item("clone", "Clonar...", cx => clone(cx, at), at.on !== null),
    checkout, fetches,
    null,
    { id: "m-commit", label: "Commit", items: [
      item("commit", "Commit", cx => commit(cx, at, "smart")), item("commit-staged", "Commit de lo almacenado provisionalmente", cx => commit(cx, at, "staged"), none || !s.staged), item("commit-all", "Commit de todo", cx => commit(cx, at, "all")),
      null,
      item("amend", "Commit (corregir el último)", async cx => { const now = await stateOf(at); return now.upstream && !now.ahead && !await confirm(cx, "El último commit ya está publicado", "Si lo corriges, tendrás que hacer un push forzado.", "Corregir") ? null : commit(cx, at, "staged", true); }, noHead),
      item("undo", "Deshacer el último commit", async cx => {
        const now = await stateOf(at), last = (await exec("git", ["log", "-1", "--format=%s"], { cwd: at.root, on: at.on })).stdout.trim();
        if ((await exec("git", ["rev-parse", "-q", "--verify", "HEAD~1"], { cwd: at.root, on: at.on })).code !== 0) throw new Error("Es el primer commit del repositorio.");
        return await confirm(cx, "¿Deshacer el último commit?", `«${last}». Sus cambios quedan almacenados provisionalmente.${now.upstream && !now.ahead ? " Ya está publicado." : ""}`, "Deshacer") ? await git(at, ["reset", "--soft", "HEAD~1"]) || " " : null;
      }, noHead),
      null,
      item("abort", `Anular ${NAMES[s?.doing] ?? "la fusión o el cambio de base"}`, async cx => await careful(cx, at) && await confirm(cx, `¿Anular ${NAMES[s.doing]}?`, "Se pierden los conflictos que ya hayas resuelto.", "Anular") ? await git(at, [s.doing, "--abort"]) || " " : null, !s?.doing),
      item("continue", `Continuar ${NAMES[s?.doing] ?? "la fusión o el cambio de base"}`, () => git(at, [s.doing, "--continue"]), !s?.doing),
    ] },
    { id: "m-changes", label: "Cambios", items: [
      item("stage", "Almacenar todos los cambios", () => git(at, ["add", "-A", "--", ":/"]), none, true), item("unstage", "Cancelar almacenamiento de todos", () => s.head ? git(at, ["reset", "-q"]) : git(at, ["rm", "-rq", "--cached", "--", ":/"]), none || !s.staged, true),
      null,
      item("discard", "Descartar todos los cambios...", cx => discard(cx, at), noHead),
    ] },
    { id: "m-sync", label: "Pull, Push", items: [
      item("sync", "Sincronizar", async cx => { const out = await pull(cx, at); return out === null ? null : (await stateOf(at)).ahead ? push(cx, at) : out; }, noRemote || !s.upstream),
      null,
      { ...pulls, id: "pull2", label: "Pull" }, item("pull-rebase", "Pull (fusionar mediante cambio de base)", cx => pull(cx, at, ["--rebase"]), noRemote || !s.upstream),
      item("pull-from", "Pull desde...", async cx => { const b = await pickRemoteBranch(cx, at, "Pull desde"); return b && await careful(cx, at) ? git(at, ["pull", b.remote, b.name]) : null; }, noRemote),
      null,
      { ...pushes, id: "push2", label: "Push" }, item("push-force", "Push (forzado)...", async cx => await confirm(cx, `¿Forzar el push de «${s.branch}»?`, "Sustituye el historial publicado. Git se niega si alguien ha subido algo que no has capturado.", "Forzar") ? push(cx, at, ["--force-with-lease"]) : null, noRemote || noHead || !s.branch),
      item("push-to", "Push a...", async cx => { const remote = (await pick(cx, "Push a", s.remotes.map(id => ({ id, label: id }))))?.id; return remote ? git(at, ["push", remote, `${s.branch}:refs/heads/${s.branch}`]) : null; }, noRemote || noHead || !s.branch),
      null,
      { ...fetches, id: "fetch2", label: "Fetch" }, item("prune", "Fetch (eliminar referencias antiguas)", () => git(at, ["fetch", "--prune"]), noRemote), item("fetch-all", "Fetch de todos los remotos", () => git(at, ["fetch", "--all"]), noRemote),
    ] },
    { id: "m-branch", label: "Rama", items: [
      { ...checkout, id: "switch", label: "Cambiar de rama..." },
      null,
      item("merge", "Fusionar rama...", async cx => { const b = await pickBranch(cx, at, `Fusionar en «${s.branch || "HEAD"}»`, b => !b.current); return b && await careful(cx, at) ? git(at, ["merge", "--no-edit", b.remote ? `${b.remote}/${b.name}` : b.name]) : null; }, noHead),
      item("rebase", "Fusionar rama mediante cambio de base...", async cx => { const b = await pickBranch(cx, at, `Cambiar la base de «${s.branch || "HEAD"}» a`, b => !b.current); return b && await careful(cx, at) ? git(at, ["rebase", b.remote ? `${b.remote}/${b.name}` : b.name]) : null; }, noHead),
      null,
      item("branch", "Crear rama...", async cx => { const name = await newName(cx, at, "Crear una rama"); return name && await careful(cx, at) ? git(at, ["switch", "-c", name]) : null; }),
      item("branch-from", "Crear rama desde...", async cx => { const b = await pickBranch(cx, at, "Crear una rama desde"), name = b && await newName(cx, at, `Crear una rama desde «${b.name}»`); return name && await careful(cx, at) ? git(at, ["switch", "--no-track", "-c", name, b.remote ? `${b.remote}/${b.name}` : b.name]) : null; }, noHead),
      item("rename", "Cambiar el nombre de la rama...", async cx => { const name = await newName(cx, at, `Nuevo nombre de «${s.branch}»`, s.branch); return name && name !== s.branch ? await git(at, ["branch", "-m", name]) || " " : null; }, noHead || !s.branch),
      item("delete", "Eliminar rama...", cx => removeBranch(cx, at), noHead),
      item("delete-remote", "Eliminar rama remota...", async cx => { const b = await pickRemoteBranch(cx, at, "Eliminar una rama remota"); return b && await confirm(cx, `¿Eliminar «${b.name}» de ${b.remote}?`, "Se borra para todas las personas que usan ese remoto.", "Eliminar") ? git(at, ["push", b.remote, "--delete", `refs/heads/${b.name}`]) : null; }, noRemote),
      null, publish,
    ] },
    { id: "m-remote", label: "Remoto", items: [
      item("remote-add", "Agregar remoto...", async cx => { const url = await text(cx, "Dirección del remoto", { placeholder: "https://github.com/usuario/repo.git" }), name = url && await text(cx, "Nombre del remoto", { value: s.remotes.includes("origin") ? "" : "origin" }); return name ? await git(at, ["remote", "add", "--", name, url]) || " " : null; }),
      item("remote-remove", "Quitar remoto...", async cx => { const name = (await pick(cx, "Quitar un remoto", s.remotes.map(id => ({ id, label: id }))))?.id; return name && await confirm(cx, `¿Quitar el remoto «${name}»?`, "Solo se quita de este repositorio; en el servidor no cambia nada.", "Quitar") ? await git(at, ["remote", "remove", name]) || " " : null; }, noRemote),
    ] },
    { id: "m-stash", label: "Stash", items: [
      item("stash", "Stash", cx => stash(cx, at, [], "Guardar los cambios en un stash"), noHead), item("stash-new", "Stash (incluir sin seguimiento)", cx => stash(cx, at, ["-u"], "Stash con los archivos nuevos"), noHead), item("stash-staged", "Stash de lo almacenado provisionalmente", cx => stash(cx, at, ["--staged"], "Stash de lo almacenado"), noHead || !s.staged),
      null,
      item("apply", "Aplicar el último stash", cx => unstash(cx, at, "apply"), noStash), item("apply-pick", "Aplicar stash...", cx => unstash(cx, at, "apply", true), noStash),
      null,
      item("pop", "Extraer el último stash", cx => unstash(cx, at, "pop"), noStash), item("pop-pick", "Extraer stash...", cx => unstash(cx, at, "pop", true), noStash),
      null,
      item("drop", "Quitar stash...", async cx => { const id = await pickStash(cx, at, "Quitar un stash"); return id && await confirm(cx, `¿Quitar ${id}?`, "Sus cambios se pierden. No se puede deshacer.", "Quitar") ? git(at, ["stash", "drop", id]) : null; }, noStash),
      item("drop-all", "Quitar todos los stashes...", async cx => { const { stashes } = await stateOf(at); return await confirm(cx, `¿Quitar los ${stashes} stashes?`, "Son los de todos los worktrees de este repositorio. No se puede deshacer.", "Quitar todos") ? await git(at, ["stash", "clear"]) || " " : null; }, noStash),
    ] },
    { id: "m-tags", label: "Etiquetas", items: [
      item("tag", "Crear etiqueta...", async cx => { const name = await text(cx, "Nombre de la etiqueta", { placeholder: "v1.0.0" }), message = name && await text(cx, `Mensaje de «${name}»`, { placeholder: "Mensaje (opcional)", optional: true }); return typeof message === "string" && name ? await git(at, ["tag", ...(message ? ["-a", "-m", message] : []), "--", name]) || " " : null; }, noHead),
      item("tag-push", "Insertar etiqueta...", async cx => { const tag = await pickTag(cx, at, "Insertar una etiqueta"), remote = tag && await pickRemote(cx, s, "¿En qué remoto?"); return remote ? git(at, ["push", remote, `refs/tags/${tag}`]) : null; }, noRemote),
      item("tag-delete", "Eliminar etiqueta...", async cx => { const tag = await pickTag(cx, at, "Eliminar una etiqueta"); return tag && await confirm(cx, `¿Eliminar la etiqueta «${tag}»?`, "Solo se borra en este ordenador.", "Eliminar") ? git(at, ["tag", "-d", "--", tag]) : null; }, noHead),
      item("tag-delete-remote", "Eliminar etiqueta remota...", async cx => { const tag = await pickTag(cx, at, "Eliminar una etiqueta remota"), remote = tag && await pickRemote(cx, s, "¿De qué remoto?"); return remote && await confirm(cx, `¿Eliminar «${tag}» de ${remote}?`, "Se borra para todas las personas que usan ese remoto.", "Eliminar") ? git(at, ["push", remote, "--delete", `refs/tags/${tag}`]) : null; }, noRemote),
    ] },
    { id: "m-trees", label: "Árboles de trabajo", items: [
      item("tree", "Crear árbol de trabajo...", open({ mod: "worktree", kind: "dialog", width: 440, height: 260, props: { folder: at.root, machine: at.on, action: "new" } }), noHead),
      item("tree-open", "Abrir en un space nuevo", async () => { run("space.new", { folder: at.root, machine: at.on ?? "" }); return null; }), item("tree-remove", "Eliminar árbol de trabajo...", cx => removeTree(cx, at), noHead),
    ] },
    null,
    item("output", "Mostrar salida de GIT", open({ mod: "vscode-git", kind: "dialog", width: 820, height: 520, props: { output: true } }), false),
  ];
}

const running = globalThis[Symbol.for("vscode.gitRunning")] ??= new Set();

/** Runs an item, one at a time in each checkout, then tells how it went and refreshes the panels. */
export async function perform(cx, at, item) {
  const key = JSON.stringify([at.on, at.root]);
  if (running.has(key)) { notify({ title: item.label, body: "Git todavía está con la operación anterior." }); return; }
  running.add(key);
  setShared("vscode.gitBusy", { ...at, label: item.label.replace(/\.\.\.$/, "") });
  try {
    // The panel's own fetch holds the same locks: let it finish first.
    for (let n = 0; n < 200 && Date.now() - (globalThis[Symbol.for("vscode.fetching")] || 0) < 60000; n++) await cx.sleep(100);
    const out = await item.run(cx);
    if (out !== null && out !== undefined && out !== false && !item.quiet) notify({ title: `${item.label.replace(/\.\.\.$/, "")}: ${base(at.root)}`, body: String(out).trim().split("\n").filter(Boolean).pop()?.slice(0, 200) || "Hecho.", level: "success" });
  } catch (error) {
    notify({ title: `${item.label.replace(/\.\.\.$/, "")}: no se ha podido`, body: String(error?.message ?? error).slice(0, 400), level: "error", timeout: 12000 });
  } finally {
    running.delete(key);
    setShared("vscode.gitBusy", null);
    changes()?.again?.();
    globalThis[Symbol.for("vscode.worktrees")]?.();
    globalThis[Symbol.for("vscode.filesView")]?.stale?.();
  }
}
