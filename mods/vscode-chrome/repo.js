import { exec } from "herdr";

const ago = (seconds) => {
  const d = Date.now() / 1000 - seconds, say = (n, one, many) => `hace ${n} ${n === 1 ? one : many}`;
  return d < 3600 ? say(Math.max(1, Math.round(d / 60)), "minuto", "minutos") : d < 86400 ? say(Math.round(d / 3600), "hora", "horas") : d < 86400 * 60 ? say(Math.round(d / 86400), "día", "días")
    : d < 86400 * 730 ? say(Math.round(d / 86400 / 30), "mes", "meses") : say(Math.round(d / 86400 / 365), "año", "años");
};

/** Reads one line's `git blame --porcelain`: { hash, who, when, subject, path }, with a null hash when it isn't committed. */
export function readBlame(text) {
  const hash = /^([0-9a-f]{40})/.exec(text)?.[1], value = key => new RegExp(`^${key} (.*)$`, "m").exec(text)?.[1];
  if (!hash) return null;
  if (/^0+$/.test(hash)) return { hash: null };
  return { hash: hash.slice(0, 10), who: value("author"), when: Number(value("author-time")), subject: value("summary"), path: value("filename") };
}

/** Keeps the repo and branch of what's on screen, and who last changed the line under the cursor. */
export class Repo {
  constructor() { this.info = null; this.line = null; this.lines = new Map(); }

  /** The repo of a folder: { root, branch }. Asked again every few seconds, as branches change elsewhere. */
  follow(folder, on, cx) {
    const key = JSON.stringify([folder, on]);
    if (!folder || this.asking || (key === this.key && Date.now() < this.next)) return;
    this.asking = true;
    cx.spawn(async cx => {
      let info = null;
      try {
        const r = await exec("git", ["-C", folder, "rev-parse", "--show-toplevel", "--abbrev-ref", "HEAD"], { on });
        const [root, branch] = r.stdout.trim().split("\n");
        if (root?.startsWith("/")) info = { root, branch: !branch || branch === "HEAD" ? "sin rama" : branch, on };
      } catch {}
      this.asking = false;
      this.key = key;
      this.next = Date.now() + 4000;
      if (JSON.stringify(info) !== JSON.stringify(this.info)) { this.info = info; cx.notify(); }
    });
  }

  /** Looks up the cursor's line once it has stayed there a moment. Unsaved text has no line numbers git knows. */
  blame(doc, number, cx) {
    const key = doc?.code && !doc.dirty && number ? `${doc.key}|${number}` : null;
    if (key === this.at && this.base === doc?.base) return;
    if (this.base !== doc?.base) this.lines.clear();
    this.at = key;
    this.base = doc?.base;
    this.timer?.cancel();
    this.line = key ? this.lines.get(key) ?? null : null;
    cx.notify();
    if (!key || this.line) return;
    this.timer = cx.timer.after(350, cx => {
      cx.spawn(async cx => {
        const cut = doc.file.lastIndexOf("/");
        try {
          const r = await exec("git", ["-C", doc.file.slice(0, cut) || "/", "blame", "--porcelain", "-L", `${number},${number}`, "--", doc.file.slice(cut + 1)], { on: doc.on });
          const found = r.code === 0 ? readBlame(r.stdout) : null;
          if (this.at !== key) return;
          this.line = found && { ...found, text: found.hash ? `${found.who}, ${ago(found.when)}` : "Sin confirmar" };
          if (this.line) this.lines.set(key, this.line);
          cx.notify();
        } catch {}
      });
    });
  }
}
