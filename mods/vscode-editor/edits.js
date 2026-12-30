/** What starts and ends a comment, by file type. */
const COMMENTS = [
  [/\.(html?|xml|svg|vue|svelte|md|markdown)$/i, ["<!-- ", " -->"]], [/\.css$/i, ["/* ", " */"]], [/\.(sql|lua|hs)$/i, ["-- ", ""]], [/\.(ini|clj|el|lisp)$/i, ["; ", ""]],
  [/(\.(py|rb|sh|bash|zsh|fish|ya?ml|toml|conf|env|r|pl|tf|gitignore|dockerignore)|(^|\/)(Dockerfile|Makefile|\.env[^/]*))$/i, ["# ", ""]],
];
const commentOf = (file) => COMMENTS.find(([pattern]) => pattern.test(file))?.[1] ?? ["// ", ""];

/** The whole lines a selection touches: { from, to }, without the last line break. */
export function linesAt(text, { start, end }) {
  const last = end > start && text[end - 1] === "\n" ? end - 1 : end, to = text.indexOf("\n", last);
  return { from: text.lastIndexOf("\n", start - 1) + 1, to: to < 0 ? text.length : to };
}

/** Adds or removes the comment marks of the selected lines. */
function comment(text, at, file) {
  const { from, to } = linesAt(text, at), [open, close] = commentOf(file), mark = open.trim(), tail = close.trim(), lines = text.slice(from, to).split("\n"), full = lines.filter(l => l.trim());
  const some = full.length ? full : lines, on = some.every(l => l.trim().startsWith(mark) && l.trim().endsWith(tail)), indent = Math.min(...some.map(l => /^\s*/.exec(l)[0].length));
  const next = lines.map(line => {
    if (!line.trim() && full.length) return line;
    if (!on) return line.slice(0, indent) + open + line.slice(indent) + close;
    const pad = /^\s*/.exec(line)[0], body = line.trim().slice(mark.length).replace(/^ /, "");
    return pad + (tail ? body.slice(0, -tail.length).replace(/ $/, "") : body);
  });
  const result = next.join("\n"), first = next[0].length - lines[0].length, all = result.length - (to - from);
  return { start: from, end: to, text: result, select: at.start === at.end ? { start: Math.max(from, at.start + first), end: Math.max(from, at.end + first) } : { start: from, end: to + all } };
}

/**
 * Edits on whole lines: from the text and its selection to the change, { start, end, text, select }, or null when there's nothing to do.
 * `select` is what stays selected afterwards.
 */
export const EDITS = {
  comment,
  lineup(text, at) {
    const { from, to } = linesAt(text, at);
    if (!from) return null;
    const top = text.lastIndexOf("\n", from - 2) + 1, above = text.slice(top, from - 1), by = above.length + 1;
    return { start: top, end: to, text: `${text.slice(from, to)}\n${above}`, select: { start: at.start - by, end: Math.min(at.end, to) - by } };
  },
  linedown(text, at) {
    const { from, to } = linesAt(text, at);
    if (to === text.length) return null;
    const next = text.indexOf("\n", to + 1), bottom = next < 0 ? text.length : next, below = text.slice(to + 1, bottom), by = below.length + 1;
    return { start: from, end: bottom, text: `${below}\n${text.slice(from, to)}`, select: { start: at.start + by, end: Math.min(at.end, to) + by } };
  },
  copyup(text, at) { const { from, to } = linesAt(text, at); return { start: from, end: from, text: `${text.slice(from, to)}\n`, select: { start: at.start, end: Math.min(at.end, to) } }; },
  copydown(text, at) { const { from, to } = linesAt(text, at), by = to - from + 1; return { start: to, end: to, text: `\n${text.slice(from, to)}`, select: { start: at.start + by, end: Math.min(at.end, to) + by } }; },
  duplicate(text, at) { return at.start === at.end ? EDITS.copydown(text, at) : { start: at.end, end: at.end, text: text.slice(at.start, at.end), select: { start: at.end, end: at.end * 2 - at.start } }; },
  deleteline(text, at) {
    const { from, to } = linesAt(text, at), last = to === text.length, start = last ? Math.max(0, from - 1) : from;
    if (!text) return null;
    return { start, end: last ? to : to + 1, text: "", select: { start, end: start } };
  },
};

/** The undo history of a text, as the stretches that changed. Typing in a row is undone together. */
export class History {
  constructor(text) { this.reset(text); }

  reset(text) { this.text = text; this.back = []; this.ahead = []; }

  /** Notes a change, given as the one stretch that differs: { start, end, text }. */
  note(edit, next, now) {
    const old = this.text.slice(edit.start, edit.end), top = this.back.at(-1), near = top && now - top.at < 1000 && !this.ahead.length;
    this.text = next;
    this.ahead = [];
    if (near && !old && !top.old && edit.text.length === 1 && edit.text !== "\n" && edit.start === top.start + top.text.length) { top.text += edit.text; top.at = now; return; }
    if (near && !edit.text && !top.text && old.length === 1 && edit.end === top.start) { top.start = edit.start; top.old = old + top.old; top.at = now; return; }
    this.back.push({ start: edit.start, old, text: edit.text, at: now });
    if (this.back.length > 500) this.back.shift();
  }

  /** The change that goes one step back, or forward, or null. */
  step(by) {
    const from = by < 0 ? this.back : this.ahead, last = from.pop();
    if (!last) return null;
    (by < 0 ? this.ahead : this.back).push({ ...last, at: 0 });
    const [gone, put] = by < 0 ? [last.text, last.old] : [last.old, last.text], end = last.start + gone.length;
    this.text = this.text.slice(0, last.start) + put + this.text.slice(end);
    return { start: last.start, end, text: put, select: { start: last.start + put.length, end: last.start + put.length } };
  }
}
