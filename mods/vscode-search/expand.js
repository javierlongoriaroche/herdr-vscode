/** The pattern as a JavaScript one, to mark and replace matches in a line; null when it can't be written that way. */
export function marker({ text, matchCase, word, regex }) {
  const source = regex ? text : text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const whole = word ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source;
  try { return new RegExp(whole, matchCase ? "gu" : "giu"); } catch {}
  try { return new RegExp(word ? `\\b(?:${source})\\b` : source, matchCase ? "g" : "gi"); } catch { return null; }
}

/** The replacement for one match: as typed, or in a regular expression with $1, $&, \n and \t filled in. */
export function expand(template, match, regex) {
  if (!regex) return template;
  return template.replace(/\$(\$|&|\d{1,2})|\\([nt\\])/g, (all, ref, escape) => {
    if (escape) return escape === "n" ? "\n" : escape === "t" ? "\t" : "\\";
    if (ref === "$") return "$";
    if (ref === "&" || ref === "0") return match[0];
    return Number(ref) < match.length ? match[Number(ref)] ?? "" : all;
  });
}

/** Replaces the matches in the given lines (from 1) only: { text, count }. Line endings are kept. */
export function replaceLines(text, lines, pattern, template, regex) {
  const all = text.split("\n");
  let count = 0;
  for (const number of new Set(lines)) {
    const line = all[number - 1];
    if (line === undefined) continue;
    const cr = line.endsWith("\r"), body = cr ? line.slice(0, -1) : line;
    let out = "", from = 0;
    pattern.lastIndex = 0;
    for (const match of body.matchAll(pattern)) {
      if (!match[0]) continue;
      let next = expand(template, match, regex);
      if (cr) next = next.replace(/\n/g, "\r\n");
      out += body.slice(from, match.index) + next;
      from = match.index + match[0].length;
      count++;
    }
    all[number - 1] = out + body.slice(from) + (cr ? "\r" : "");
  }
  return { text: all.join("\n"), count };
}
