import net from "net";
import { appHome, exec, notify, readTextFile } from "herdr";
import { docs } from "./open.js";

const CODE = /\.[cm]?[jt]sx?$/;
const tools = () => `${appHome()}/tools/typescript`;

/** Sends one request to the bridge and reads its answer, which is plain ASCII. */
async function send({ port, token }, request) {
  const socket = await net.connect("127.0.0.1", port), parts = [];
  try {
    await socket.write(`${JSON.stringify({ token, ...request })}\n`);
    for (let bytes = await socket.read(65536); bytes; bytes = await socket.read(65536)) {
      let text = "";
      for (let i = 0; i < bytes.length; i += 4096) text += String.fromCharCode(...bytes.subarray(i, i + 4096));
      parts.push(text);
    }
  } finally { socket.close(); }
  if (!parts.length) throw new Error("El servidor de TypeScript no ha contestado.");
  return JSON.parse(parts.join(""));
}

/**
 * The TypeScript server the editor asks about names and types. It opens at the first question and closes after a while unused.
 * `state` is "off", "opening", "on" or "missing", when it isn't installed.
 */
export class Types {
  constructor(cx) {
    this.state = "off";
    this.mb = 0;
    globalThis[Symbol.for("vscode.types")] = this;
    // One left open by a reload of this mod or of Herdr.
    cx.spawn(async () => { try { const link = JSON.parse(await readTextFile(`${tools()}/server.json`)); await send(link, { method: "status" }); this.link ??= link; await this.look(); } catch {} });
    cx.timer.every(3000, cx => { if (this.link && !this.looking) cx.spawn(() => this.look()); });
  }

  /** Whether it can answer about a file: code on this computer. */
  handles(doc) { return Boolean(doc?.code) && doc.on === null && CODE.test(doc.file ?? ""); }

  async look() {
    this.looking = true;
    try {
      const { servers = [] } = await send(this.link, { method: "status" });
      this.mb = servers.reduce((sum, s) => sum + s.mb, 0);
      if (!this.asking) this.state = servers.length ? "on" : "off";
    } catch { if (!this.asking) { this.link = null; this.state = "off"; } }
    finally { this.looking = false; }
  }

  /** Opens the bridge, or finds the one already open. */
  async connect() {
    const r = await exec("node", [`${appHome()}/mods/vscode-types/bridge.cjs`, "start", tools()], { timeout: 15000 });
    if (r.code) throw new Error(r.stderr.trim().split("\n").pop() || "El servidor de TypeScript no ha arrancado.");
    const link = JSON.parse(r.stdout);
    if (link.missing) { this.state = "missing"; return null; }
    return this.link = link;
  }

  /**
   * Asks about a place in a file, with the texts being edited.
   * @returns The answer, or null when the server isn't installed.
   */
  async ask(method, doc, more = {}) {
    const files = new Map([[doc.file, doc.code.value()]]);
    for (const other of docs().values()) if (other.dirty && this.handles(other) && !files.has(other.file)) files.set(other.file, other.code.value());
    const request = { method, file: doc.file, texts: [...files].map(([file, text]) => ({ file, text })), ...more };
    this.asking = (this.asking ?? 0) + 1;
    if (this.state !== "on") this.state = "opening";
    try {
      let answer;
      try { if (this.link) answer = await send(this.link, request); } catch { this.link = null; }
      if (!answer) { const link = await (this.connecting ??= this.connect().finally(() => { this.connecting = null; })); if (!link) return null; answer = await send(link, request); }
      if (answer.error) throw new Error(answer.error);
      this.state = "on";
      return answer;
    } catch (error) { this.state = "off"; throw error; }
    finally { this.asking--; if (this.link && !this.looking) this.look(); }
  }

  async stop() {
    try { if (this.link) await send(this.link, { method: "stop" }); } catch { this.link = null; }
    this.state = "off";
    this.mb = 0;
  }

  /** Tells how to install it. */
  explain() { notify({ title: "TypeScript no está instalado", body: `Ejecuta en una terminal: npm install --prefix ${tools()} typescript@7` }); }

  /** Closes the server, or opens it for a file. */
  async toggle(doc) {
    if (this.state === "on" || this.state === "opening") return this.stop();
    this.state = "off";
    if (!this.handles(doc)) return;
    try { if (!await this.ask("open", doc)) this.explain(); }
    catch (error) { notify({ title: "No se ha podido abrir el servidor de TypeScript", body: String(error?.message ?? error) }); }
  }
}
