/**
 * Keeps TypeScript servers open for the editor, which can't talk to a long-running program by itself.
 * `node bridge.cjs start <tools folder>` opens it, unless it's already there, and prints { port, token }.
 * It listens on this computer only and asks for the token. Each connection is one request: a line of JSON, answered with another.
 */
const { spawn, execFile } = require("child_process"), { randomBytes, timingSafeEqual } = require("crypto"), fs = require("fs"), net = require("net"), path = require("path");
const { pathToFileURL, fileURLToPath } = require("url");

const [mode, tools] = process.argv.slice(2), STATE = path.join(tools, "server.json");
const IDLE = Number(process.env.VSCODE_TYPES_IDLE) || 10 * 60000, MOST = 2, FOLDERS = 8000;
const wait = ms => new Promise(done => setTimeout(done, ms));
const read = file => { try { return fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"); } catch { return null; } };

/** The native compiler for this computer, or null when it isn't installed. */
function compiler() {
  const lib = path.join(tools, "node_modules", "@typescript", `typescript-${process.platform}-${process.arch}`, "lib");
  return [path.join(lib, "tsc"), path.join(lib, "tsc.exe")].find(file => fs.existsSync(file)) ?? null;
}

/** The repo a file is in, or the closest folder with a project file. */
function rootOf(file) {
  let project = null;
  for (let dir = path.dirname(file); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    if (fs.existsSync(path.join(dir, "tsconfig.json")) || fs.existsSync(path.join(dir, "jsconfig.json"))) project = dir;
    if (dir === path.dirname(dir)) return project ?? path.dirname(file);
  }
}

const KIND = file => /\.tsx$/.test(file) ? "typescriptreact" : /\.[cm]?ts$/.test(file) ? "typescript" : /\.jsx$/.test(file) ? "javascriptreact" : "javascript";
const uriOf = file => pathToFileURL(file).href;

/** Where an offset falls in a text, as { line, character } from 0. */
function place(text, at) {
  const before = text.slice(0, at), line = before.split("\n").length - 1;
  return { line, character: at - (before.lastIndexOf("\n") + 1) };
}
function offset(text, { line, character }) {
  let at = 0;
  for (let i = 0; i < line; i++) { const next = text.indexOf("\n", at); if (next < 0) return text.length; at = next + 1; }
  return Math.min(text.length, at + character);
}

/** One TypeScript server, for one repo. */
class Server {
  constructor(root) {
    this.root = root;
    this.used = Date.now();
    this.next = 0;
    this.waiting = new Map();
    this.open = new Map();
    this.changes = new Map();
    this.watchers = new Map();
    this.buffer = Buffer.alloc(0);
    this.busy = 0;
    this.child = spawn(compiler(), ["--lsp", "--stdio"], { cwd: root, stdio: ["pipe", "pipe", "ignore"] });
    this.child.stdout.on("data", data => this.take(data));
    this.child.stdin.on("error", () => {});
    this.child.on("error", () => this.end());
    this.child.on("exit", () => this.end());
    this.ready = this.start();
    this.ready.catch(() => {});
  }

  async start() {
    await this.ask("initialize", { processId: process.pid, rootUri: uriOf(this.root), workspaceFolders: [{ uri: uriOf(this.root), name: path.basename(this.root) }],
      capabilities: { workspace: { configuration: true, didChangeWatchedFiles: { dynamicRegistration: true } },
        textDocument: { hover: { contentFormat: ["markdown", "plaintext"] }, completion: { completionItem: { resolveSupport: { properties: ["additionalTextEdits", "detail", "documentation"] } } } } } });
    this.tell("initialized", {});
    this.watch();
  }

  send(message) {
    const text = JSON.stringify({ jsonrpc: "2.0", ...message });
    if (!this.over) this.child.stdin.write(`Content-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`);
  }
  tell(method, params) { this.send({ method, params }); }
  ask(method, params) {
    if (this.over) return Promise.reject(new Error("El servidor de TypeScript se ha cerrado."));
    return new Promise((done, fail) => { const id = ++this.next; this.waiting.set(id, { done, fail }); this.send({ id, method, params }); });
  }

  take(data) {
    this.buffer = Buffer.concat([this.buffer, data]);
    for (;;) {
      const head = this.buffer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const size = Number(/content-length: (\d+)/i.exec(this.buffer.toString("latin1", 0, head))[1]), end = head + 4 + size;
      if (this.buffer.length < end) return;
      const message = JSON.parse(this.buffer.toString("utf8", head + 4, end));
      this.buffer = this.buffer.subarray(end);
      if (message.method) { if (message.id !== undefined) this.send({ id: message.id, result: message.method === "workspace/configuration" ? message.params.items.map(() => null) : null }); continue; }
      const asked = this.waiting.get(message.id);
      this.waiting.delete(message.id);
      if (message.error) asked?.fail(new Error(message.error.message)); else asked?.done(message.result);
    }
  }

  /** Follows the repo's folders: the server only hears of changes made outside the editor if it's told. */
  watch() {
    execFile("git", ["-C", this.root, "-c", "core.quotePath=false", "ls-files", "-co", "--exclude-standard"], { maxBuffer: 1 << 28 }, (error, out) => {
      if (this.over) return;
      const folders = new Set([this.root]);
      for (const file of error ? [] : out.split("\n")) for (let dir = path.dirname(file); dir !== "." && !folders.has(path.join(this.root, dir)); dir = path.dirname(dir)) folders.add(path.join(this.root, dir));
      for (const folder of [...folders].slice(0, FOLDERS)) this.follow(folder);
    });
  }
  follow(folder) {
    if (this.watchers.has(folder) || this.watchers.size >= FOLDERS || this.over) return;
    try {
      const watcher = fs.watch(folder, (_event, name) => name && this.changed(path.join(folder, name)));
      watcher.on("error", () => { watcher.close(); this.watchers.delete(folder); });
      this.watchers.set(folder, watcher);
    } catch {}
  }
  changed(file) {
    const stat = fs.statSync(file, { throwIfNoEntry: false }), name = path.basename(file);
    if (stat?.isDirectory()) {
      if (name === "node_modules" || name === ".git" || this.watchers.has(file)) return;
      this.follow(file);
      try { for (const inside of fs.readdirSync(file)) this.changed(path.join(file, inside)); } catch {}
      return;
    }
    if (!stat && this.watchers.has(file)) { this.watchers.get(file).close(); this.watchers.delete(file); }
    if (!stat || /\.([cm]?[jt]sx?|json)$/.test(name)) this.changes.set(file, stat ? this.changes.get(file) === 3 || !this.changes.has(file) && Date.now() - stat.birthtimeMs < 2000 ? 1 : 2 : 3);
  }
  flush() {
    if (!this.changes.size) return;
    this.tell("workspace/didChangeWatchedFiles", { changes: [...this.changes].map(([file, type]) => ({ uri: uriOf(file), type })) });
    this.changes.clear();
  }

  /** Gives the server the texts being edited. The rest it reads from disk. */
  sync(texts) {
    for (const { file, text } of texts) {
      const known = this.open.get(file);
      if (!known) { this.open.set(file, { text, version: 1 }); this.tell("textDocument/didOpen", { textDocument: { uri: uriOf(file), languageId: KIND(file), version: 1, text } }); }
      else if (known.text !== text) { known.text = text; this.tell("textDocument/didChange", { textDocument: { uri: uriOf(file), version: ++known.version }, contentChanges: [{ text }] }); }
    }
    const now = new Set(texts.map(t => t.file));
    for (const file of this.open.keys()) if (!now.has(file)) { this.open.delete(file); this.tell("textDocument/didClose", { textDocument: { uri: uriOf(file) } }); }
  }

  textOf(file) { return this.open.get(file)?.text ?? read(file); }

  /** Places in files, with the line each one is in. */
  places(list) {
    const lines = new Map(), seen = new Set();
    return (Array.isArray(list) ? list : list ? [list] : []).flatMap(item => {
      const file = fileURLToPath(item.uri ?? item.targetUri), range = item.range ?? item.targetSelectionRange, key = `${file}:${range.start.line}:${range.start.character}`;
      if (seen.has(key)) return [];
      seen.add(key);
      if (!lines.has(file)) lines.set(file, (this.textOf(file) ?? "").split("\n"));
      const text = lines.get(file)[range.start.line] ?? "", at = range.start.character;
      return [{ file, line: range.start.line + 1, text: text.slice(0, 400), at, length: range.end.line === range.start.line ? range.end.character - at : text.length - at }];
    });
  }

  async run({ method, file, at, texts, query, index }) {
    await this.ready;
    if (method === "filter") return this.filter(query);
    if (method === "resolve") return this.resolve(index);
    await wait(20);
    this.flush();
    this.sync(texts);
    const text = this.textOf(file), here = { textDocument: { uri: uriOf(file) }, position: place(text, at) };
    if (method === "definition") {
      const found = this.places(await this.ask("textDocument/definition", here));
      const own = found.some(f => f.file === file && f.line === here.position.line + 1 && at >= offset(text, { line: f.line - 1, character: f.at }) && at <= offset(text, { line: f.line - 1, character: f.at + f.length }));
      return own ? { own } : { found };
    }
    if (method === "references") return { found: this.places(await this.ask("textDocument/references", { ...here, context: { includeDeclaration: true } })) };
    if (method === "info") { const told = (await this.ask("textDocument/hover", here))?.contents; return { text: (Array.isArray(told) ? told : [told]).map(x => x?.value ?? x ?? "").join("\n\n").trim() }; }
    if (method === "complete") {
      const list = await this.ask("textDocument/completion", here), word = /[\w$]*$/.exec(text.slice(0, at))[0];
      this.offered = { items: list?.items ?? list ?? [], defaults: list?.itemDefaults, file, text };
      return { start: at - word.length, end: at, word, ...this.filter(word) };
    }
    throw new Error(`No sé hacer «${method}».`);
  }

  /** The offered names that match what's typed: those that start with it first, then those that have its letters in order. */
  filter(query) {
    const typed = query.toLowerCase(), found = [];
    this.offered?.items.forEach((item, index) => {
      const name = (item.filterText ?? item.label).toLowerCase(), rank = name.startsWith(typed) ? (item.label.startsWith(query) ? 0 : 1) : name.includes(typed) ? 2 : 3;
      if (rank === 3) { let at = -1; for (const c of typed) { at = name.indexOf(c, at + 1); if (at < 0) return; } }
      found.push({ index, rank, item });
    });
    found.sort((a, b) => a.rank - b.rank || (a.item.sortText ?? a.item.label).localeCompare(b.item.sortText ?? b.item.label) || a.item.label.length - b.item.label.length || a.item.label.localeCompare(b.item.label));
    return { total: found.length, items: found.slice(0, 100).map(({ index, item }) => ({ index, label: item.label, kind: item.kind ?? 1, from: item.labelDetails?.description ?? "" })) };
  }

  /** What an offered name writes, with the import it needs, and what it is. */
  async resolve(index) {
    const { items, text } = this.offered ?? {}, item = items?.[index];
    if (!item) throw new Error("La lista ya no está al día. Vuelve a pedirla.");
    const full = await this.ask("completionItem/resolve", item), about = full.documentation?.value ?? full.documentation ?? "";
    return { insert: (full.textEdit?.newText ?? full.insertText ?? full.label), detail: full.detail ?? "", about, more: (full.additionalTextEdits ?? []).map(e => ({ start: offset(text, e.range.start), end: offset(text, e.range.end), text: e.newText })) };
  }

  end() {
    if (this.over) return;
    this.over = true;
    servers.delete(this.root);
    for (const watcher of this.watchers.values()) watcher.close();
    for (const { fail } of this.waiting.values()) fail(new Error("El servidor de TypeScript se ha cerrado."));
    this.waiting.clear();
    this.child.kill();
  }
}

const servers = new Map();

/** Memory of each open server, in MB. */
function status() {
  const all = [...servers.values()];
  if (!all.length) return Promise.resolve({ servers: [] });
  return new Promise(done => execFile("ps", ["-o", "pid=,rss=", "-p", all.map(s => s.child.pid).join(",")], (_error, out) => {
    const sizes = new Map((out ?? "").trim().split("\n").map(line => line.trim().split(/\s+/).map(Number)));
    done({ servers: all.map(s => ({ root: s.root, mb: Math.round((sizes.get(s.child.pid) ?? 0) / 1024), busy: s.busy > 0 })) });
  }));
}

async function answer(request) {
  if (request.method === "status") return status();
  if (request.method === "stop") { for (const server of [...servers.values()]) server.end(); return {}; }
  const root = rootOf(request.file);
  let server = servers.get(root);
  if (!server) {
    if (["filter", "resolve"].includes(request.method)) throw new Error("La lista ya no está al día. Vuelve a pedirla.");
    const idle = [...servers.values()].filter(s => !s.busy).sort((a, b) => a.used - b.used);
    while (servers.size >= MOST && idle.length) idle.shift().end();
    servers.set(root, server = new Server(root));
  }
  server.busy++;
  try { return request.method === "open" ? (await server.ready, {}) : await server.run(request); }
  finally { server.busy--; server.used = Date.now(); }
}

function serve() {
  const token = randomBytes(24).toString("hex");
  const same = given => typeof given === "string" && given.length === token.length && timingSafeEqual(Buffer.from(given), Buffer.from(token));
  const door = net.createServer(socket => {
    let text = "";
    socket.setEncoding("utf8");
    socket.on("error", () => {});
    socket.on("data", async part => {
      text += part;
      if (text.length > 1 << 26) return socket.destroy();
      const end = text.indexOf("\n");
      if (end < 0) return;
      socket.removeAllListeners("data");
      let reply;
      try {
        const request = JSON.parse(text.slice(0, end));
        if (!same(request.token)) return socket.destroy();
        reply = await answer(request);
      } catch (error) { reply = { error: String(error?.message ?? error) }; }
      // Plain ASCII, so the other side can read it byte by byte.
      socket.end(JSON.stringify(reply).replace(/[\u007f-\uffff]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`));
    });
  });
  const leave = () => {
    for (const server of [...servers.values()]) server.end();
    try { if (JSON.parse(fs.readFileSync(STATE, "utf8")).token === token) fs.unlinkSync(STATE); } catch {}
    process.exit();
  };
  let empty = Date.now();
  setInterval(() => {
    for (const server of [...servers.values()]) if (!server.busy && Date.now() - server.used > IDLE) server.end();
    if (servers.size) empty = Date.now(); else if (Date.now() - empty > Math.min(IDLE, 30000)) leave();
  }, Math.min(IDLE / 4, 10000));
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) process.on(signal, leave);
  door.listen(0, "127.0.0.1", () => {
    fs.rmSync(STATE, { force: true });
    fs.writeFileSync(STATE, JSON.stringify({ port: door.address().port, token, pid: process.pid }), { mode: 0o600 });
  });
}

/** Whether the bridge a state file tells of still answers. */
const alive = state => new Promise(done => {
  const socket = net.connect(state.port, "127.0.0.1", () => socket.write(`${JSON.stringify({ token: state.token, method: "status" })}\n`));
  let text = "";
  socket.setTimeout(2000, () => { socket.destroy(); done(false); });
  socket.on("data", part => { text += part; }).on("end", () => done(text.startsWith("{"))).on("error", () => done(false)).on("close", () => done(false));
});

const state = () => { try { return JSON.parse(fs.readFileSync(STATE, "utf8")); } catch { return null; } };

async function start() {
  if (!compiler()) { console.log(JSON.stringify({ missing: true })); return; }
  const old = state();
  if (old && await alive(old)) { console.log(JSON.stringify(old)); return; }
  spawn(process.execPath, [__filename, "serve", tools], { detached: true, stdio: "ignore", cwd: tools }).unref();
  for (let i = 0; i < 100; i++) {
    await wait(50);
    const now = state();
    if (now && now.token !== old?.token) { console.log(JSON.stringify(now)); return; }
  }
  throw new Error("El servidor de TypeScript no ha arrancado.");
}

if (mode === "serve") serve(); else start().catch(error => { console.error(error.message); process.exit(1); });
