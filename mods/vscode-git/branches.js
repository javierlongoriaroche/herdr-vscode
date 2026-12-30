import { exec, shared, agents, panes } from "herdr";

const git = (root, on, args) => exec("git", ["-C", root, ...args], { on, timeout: 600000 });

/** A repo's branches, the latest first: [{ name, remote, current, elsewhere }]. Remote ones only when there's no local one. */
export async function branches(root, on) {
  const r = await git(root, on, ["for-each-ref", "--sort=-committerdate", "--format=%(refname)%09%(HEAD)%09%(worktreepath)%09%(symref)", "refs/heads", "refs/remotes"]);
  if (r.code !== 0) throw new Error(r.stderr.trim());
  const rows = r.stdout.split("\n").filter(Boolean).map(line => line.split("\t")).filter(([, , , symref]) => !symref);
  const local = rows.filter(([ref]) => ref.startsWith("refs/heads/")).map(([ref, head, tree]) => ({ name: ref.slice(11), remote: null, current: head === "*", elsewhere: head !== "*" && tree ? tree : null }));
  const known = new Set(local.map(b => b.name));
  return [...local, ...rows.filter(([ref]) => ref.startsWith("refs/remotes/")).map(([ref]) => {
    const full = ref.slice(13), at = full.indexOf("/");
    return { name: full.slice(at + 1), remote: full.slice(0, at), current: false, elsewhere: null };
  }).filter(b => !known.has(b.name))];
}

/** Why a repo can't change branches now, or null. */
export async function blocker(root, on) {
  if (Object.keys(shared("vscode.dirty") ?? {}).some(k => k.startsWith(`${on ?? ""}:${root}/`))) return "Hay archivos sin guardar en el editor.";
  const r = await git(root, on, ["--no-optional-locks", "status", "--porcelain", "--untracked-files=no"]);
  if (r.code !== 0) throw new Error(r.stderr.trim());
  return r.stdout.trim() ? "Hay cambios sin confirmar: haz un commit o guárdalos con git stash." : null;
}

/** Whether an agent is working inside a repo right now. */
export function busyAgent(root, on) {
  const all = panes();
  return on === null && agents().some(a => { const cwd = all.find(p => p.pane === a.pane)?.cwd; return a.status === "working" && cwd && (cwd === root || cwd.startsWith(`${root}/`) || root.startsWith(`${cwd}/`)); });
}

/** Changes a repo's branch. Nothing is forced: git's own refusal comes back as the error. */
export async function change(root, on, branch) {
  const why = await blocker(root, on);
  if (why) throw new Error(why);
  const r = await git(root, on, branch.remote ? ["switch", "--track", `${branch.remote}/${branch.name}`] : ["switch", "--no-guess", branch.name]);
  if (r.code !== 0) throw new Error(r.stderr.trim() || "Git no ha podido cambiar de rama.");
}
