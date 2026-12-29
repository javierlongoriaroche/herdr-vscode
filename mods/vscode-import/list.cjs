const fs = require("fs"), os = require("os"), path = require("path");
const { execFileSync } = require("child_process");
const { fileURLToPath } = require("url");
const HOME = os.homedir();

const attempt = (make, or) => { try { return make(); } catch { return or; } };
const isFolder = (file) => attempt(() => fs.statSync(file).isDirectory(), false);

/** Reads JSON as VS Code writes it: with comments and commas before a closing bracket. */
function parse(text) {
  const plain = text.replace(/^\uFEFF/, "").replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_all, string) => string ?? "");
  return JSON.parse(plain.replace(/("(?:\\.|[^"\\])*")|,(?=\s*[}\]])/g, (_all, string) => string ?? ""));
}

/** A path on this computer from a file: address; null for the ones on other machines. */
const local = (uri) => attempt(() => fileURLToPath(uri).replace(/(.)\/+$/, "$1"), null);

/** A workspace file as a name and its folders, counting those that are gone or on another machine. */
function workspace(file, at) {
  const list = parse(fs.readFileSync(file, "utf8")).folders;
  if (!Array.isArray(list)) return null;
  const folders = [];
  let missing = 0;
  for (const item of list) {
    const folder = typeof item?.path === "string" ? path.resolve(path.dirname(file), item.path) : typeof item?.uri === "string" ? local(item.uri) : null;
    if (!folder || !isFolder(folder)) missing++;
    else if (!folders.some(f => f.path === folder)) folders.push({ path: folder, name: item.name || path.basename(folder) || folder });
  }
  return { kind: "workspace", name: path.basename(file, ".code-workspace"), source: file, folders, missing, at };
}

const folder = (source, at) => ({ kind: "folder", name: path.basename(source) || source, source, folders: [{ path: source, name: path.basename(source) || source }], missing: 0, at });

/** What VS Code, or an editor made from it, remembers having opened, with when it was last used. */
function remembered() {
  const config = process.platform === "darwin" ? `${HOME}/Library/Application Support` : process.env.XDG_CONFIG_HOME || `${HOME}/.config`, found = new Map();
  for (const editor of attempt(() => fs.readdirSync(config), [])) {
    const storage = `${config}/${editor}/User/workspaceStorage`;
    for (const id of attempt(() => fs.readdirSync(storage), [])) attempt(() => {
      const entry = JSON.parse(fs.readFileSync(`${storage}/${id}/workspace.json`, "utf8")), source = local(entry.workspace ?? entry.folder);
      if (!source || source.startsWith(`${config}/`)) return;
      const at = attempt(() => fs.statSync(`${storage}/${id}/state.vscdb`).mtimeMs, 0);
      found.set(source, { workspace: Boolean(entry.workspace), at: Math.max(at, found.get(source)?.at ?? 0) });
    });
  }
  return found;
}

/** The workspace files in the home folder, skipping hidden and generated folders. */
function saved() {
  const skipped = [".?*", "node_modules", "snap", "dist", "build"].flatMap((name, i) => [...(i ? ["-o"] : []), "-name", name]);
  const args = [HOME, "-mindepth", "1", "-maxdepth", "7", "(", ...skipped, ")", "-prune", "-o", "-name", "*.code-workspace", "-type", "f", "-print"];
  const text = attempt(() => execFileSync("find", args, { encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }), null);
  return (text ?? "").split("\n").filter(Boolean);
}

/** One entry for a path typed by the person. */
function typed(text) {
  const file = path.resolve(text.replace(/^~(?=\/|$)/, HOME));
  return isFolder(file) ? folder(file, 0) : workspace(file, 0);
}

function all() {
  const known = remembered(), entries = [];
  for (const file of saved()) if (!known.has(file)) known.set(file, { workspace: true, at: 0 });
  for (const [source, { workspace: many, at }] of known) {
    const entry = many ? attempt(() => workspace(source, at), null) : isFolder(source) ? folder(source, at) : null;
    if (entry && (entry.folders.length || entry.missing)) entries.push(entry);
  }
  const alone = new Map(entries.filter(e => e.kind === "workspace" && e.folders.length === 1 && !e.missing).map(e => [e.folders[0].path, e]));
  for (const entry of entries) { const same = entry.kind === "folder" && alone.get(entry.source); if (same) same.at = Math.max(same.at, entry.at); }
  return entries.filter(e => e.kind === "workspace" || !alone.has(e.source)).sort((a, b) => b.at - a.at || a.name.localeCompare(b.name));
}

const text = process.argv[2];
console.log(JSON.stringify(text ? [attempt(() => typed(text), null)].filter(Boolean) : all()));
