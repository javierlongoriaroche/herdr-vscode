/** Renames a session or sends it to the trash: node change.cjs rename|delete <conversation file> [new name] */
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const [action, file, name] = process.argv.slice(2), id = path.basename(file, ".jsonl"), folder = file.slice(0, -6), account = path.resolve(file, "../../..");

/** Whether Claude has the session open: it would write its own name again, or keep writing to a deleted file. */
function isOpen() {
  let names = [];
  try { names = fs.readdirSync(`${account}/sessions`).filter(n => n.endsWith(".json")); } catch { return false; }
  return names.some(n => {
    try { const s = JSON.parse(fs.readFileSync(`${account}/sessions/${n}`, "utf8")); if (s.sessionId !== id) return false; process.kill(s.pid, 0); return true; } catch { return false; }
  });
}

/** Leaves the name in the same places as Claude's own /rename. The date stays, so the session keeps its place in the list. */
function rename() {
  const { atime, mtime } = fs.statSync(file), handle = fs.openSync(file, "r+");
  try {
    const last = Buffer.alloc(1), { size } = fs.fstatSync(handle);
    fs.readSync(handle, last, 0, 1, size - 1);
    const lines = [{ type: "custom-title", customTitle: name, sessionId: id }, { type: "agent-name", agentName: name, sessionId: id }].map(r => `${JSON.stringify(r)}\n`).join("");
    fs.writeSync(handle, (last[0] === 10 ? "" : "\n") + lines, size);
  } finally { fs.closeSync(handle); }
  fs.utimesSync(file, atime, mtime);
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  fs.writeFileSync(`${folder}/custom-title.json.tmp`, JSON.stringify({ customTitle: name }), { mode: 0o600 });
  fs.renameSync(`${folder}/custom-title.json.tmp`, `${folder}/custom-title.json`);
}

try {
  if (!/^[0-9a-f-]{36}$/.test(id) || path.basename(path.resolve(file, "../..")) !== "projects") throw new Error("no es una sesión de Claude");
  if (!fs.existsSync(file)) throw new Error("la sesión ya no existe");
  if (isOpen()) throw new Error("está abierta; ciérrala antes");
  if (action === "rename") { if (!name?.trim()) throw new Error("el nombre está vacío"); rename(); }
  else if (action === "delete") execFileSync("gio", ["trash", "--", file, ...(fs.existsSync(folder) ? [folder] : [])], { stdio: "pipe" });
  else throw new Error("acción desconocida");
} catch (error) { console.error(String(error.stderr ?? "").trim() || error.message); process.exit(1); }
