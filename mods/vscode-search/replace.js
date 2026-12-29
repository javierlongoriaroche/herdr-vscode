import { readTextFile, writeTextFile, shared } from "herdr";
import { replaceLines } from "./expand.js";

const ABREAST = 8;

/** Runs `work` over the items, a few at a time. */
async function each(items, work) {
  const queue = [...items];
  await Promise.all(Array.from({ length: ABREAST }, async () => { while (queue.length) await work(queue.shift()); }));
}

/**
 * Replaces the listed matches on disk. A file is written only if it's still what was just read,
 * and one with unsaved changes in the editor is left alone.
 * @returns { count, changed: [{ path, before, after }], skipped: [{ path, why }] }
 */
export async function replaceIn(files, pattern, template, regex) {
  const changed = [], skipped = [];
  let count = 0;
  await each(files, async file => {
    const path = `${file.root}/${file.path}`;
    if (shared("vscode.dirty")?.[`:${path}`]) { skipped.push({ path: file.path, why: "cambios sin guardar" }); return; }
    try {
      const before = await readTextFile(path);
      if (before === null) throw new Error("ya no existe");
      if (before.includes("\uFFFD")) throw new Error("no es UTF-8");
      const pass = replaceLines(before, file.hits.map(h => h.line), new RegExp(pattern.source, pattern.flags), template, regex);
      if (!pass.count) throw new Error("ya no coincide");
      if (pass.text !== before) {
        await writeTextFile(path, pass.text, before);
        changed.push({ path, before, after: pass.text });
      }
      count += pass.count;
    } catch (error) { skipped.push({ path: file.path, why: String(error?.message ?? error).slice(0, 80) }); }
  });
  return { count, changed, skipped };
}

/** Puts back the files of a replacement, except those changed since. */
export async function undo(changed) {
  const skipped = [];
  let count = 0;
  await each(changed, async ({ path, before, after }) => {
    try {
      if (shared("vscode.dirty")?.[`:${path}`]) throw new Error("cambios sin guardar");
      await writeTextFile(path, before, after);
      count++;
    } catch { skipped.push({ path, why: "ha cambiado después" }); }
  });
  return { count, skipped };
}
