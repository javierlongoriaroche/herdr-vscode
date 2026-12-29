const fs = require("fs"), os = require("os"), path = require("path");
const HOME = os.homedir(), PART = 65536;

/** The first and last part of a file: its titles are written again near the end. */
function ends(file, size) {
  const handle = fs.openSync(file, "r");
  try {
    const read = (from, length) => { const buffer = Buffer.alloc(length); return buffer.toString("utf8", 0, fs.readSync(handle, buffer, 0, length, from)); };
    return size <= PART * 2 ? [read(0, size), ""] : [read(0, PART), read(size - PART, PART)];
  } finally { fs.closeSync(handle); }
}

const records = (text) => text.split("\n").flatMap(line => { try { return [JSON.parse(line)]; } catch { return []; } });

/** A text without what the editor adds around it, even when it was cut short. */
const clean = (text) => String(text).replace(/<(ide_\w+|system-reminder|task-notification|agent-message)\b[^>]*>[\s\S]*?(<\/\1>|$)/g, "").replace(/<[^>\n]{1,60}>/g, "").replace(/\s+/g, " ").trim();

/** What the person wrote in a message, without what the editor or the commands add around it. */
function written(record) {
  if (record.type !== "user" || record.isMeta || record.isSidechain) return "";
  const content = record.message?.content, text = typeof content === "string" ? content : (content ?? []).filter(b => b.type === "text").map(b => b.text).join(" ");
  if (/^\s*(<local-command|Caveat:|\[Request interrupted)/.test(text)) return "";
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text);
  if (command) return `${command[1]} ${/<command-args>([^<]*)/.exec(text)?.[1] ?? ""}`.trim();
  return clean(text);
}

/** A session's title: the one given by hand, the one Claude made, or its first message. */
function describe(file) {
  const stat = fs.statSync(file), [head, tail] = ends(file, stat.size), first = records(head), all = [...first, ...records(tail)];
  const last = (type, key) => all.filter(r => r.type === type && r[key]).map(r => clean(r[key])).filter(Boolean).pop();
  const prompt = first.map(written).find(Boolean);
  const title = last("custom-title", "customTitle") ?? last("ai-title", "aiTitle") ?? prompt ?? last("last-prompt", "lastPrompt");
  if (!title) return null;
  return { id: path.basename(file, ".jsonl"), file, title: title.slice(0, 200), prompt: (prompt ?? "").slice(0, 300), cwd: all.find(r => r.cwd)?.cwd ?? null, at: stat.mtimeMs };
}

const attempt = (make, or) => { try { return make(); } catch { return or; } };

/** The sessions open now, with the Herdr terminal each one is in. */
function open(folder) {
  const found = {};
  for (const name of attempt(() => fs.readdirSync(`${folder}/sessions`), [])) {
    if (!name.endsWith(".json")) continue;
    const s = attempt(() => JSON.parse(fs.readFileSync(`${folder}/sessions/${name}`, "utf8")));
    if (!s?.sessionId || !attempt(() => process.kill(s.pid, 0), false)) continue;
    const env = attempt(() => fs.readFileSync(`/proc/${s.pid}/environ`, "utf8"), "");
    found[s.sessionId] = { terminal: /(?:^|\0)HC_TERMINAL_ID=([^\0]*)/.exec(env)?.[1] ?? null, status: s.status ?? null };
  }
  return found;
}

/** Every Claude account in the home folder: ~/.claude and each ~/.claude-<name>. */
const accounts = fs.readdirSync(HOME).filter(name => /^\.claude(-[\w-]+)?$/.test(name) && fs.existsSync(`${HOME}/${name}/projects`)).sort().map(name => {
  const folder = `${HOME}/${name}`, command = name.slice(1), live = open(folder), sessions = [];
  for (const project of fs.readdirSync(`${folder}/projects`)) for (const file of attempt(() => fs.readdirSync(`${folder}/projects/${project}`), [])) {
    if (!file.endsWith(".jsonl")) continue;
    const session = attempt(() => describe(`${folder}/projects/${project}/${file}`), null);
    if (session && !session.cwd?.startsWith(`${os.tmpdir()}/`)) sessions.push({ ...session, gone: Boolean(session.cwd) && !fs.existsSync(session.cwd), ...(live[session.id] ? { live: live[session.id] } : {}) });
  }
  const known = [`${HOME}/.local/bin`, ...(process.env.PATH ?? "").split(":")].some(dir => fs.existsSync(`${dir}/${command}`));
  return { name: command, run: name === ".claude" || known ? [command] : ["env", `CLAUDE_CONFIG_DIR=${folder}`, "claude"], sessions: sessions.sort((a, b) => b.at - a.at) };
});
console.log(JSON.stringify(accounts));
