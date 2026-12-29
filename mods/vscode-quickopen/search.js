/** Splits "name:12" into the text to look for and the line. */
export function parseQuery(text) {
  const [, name, line] = /^(.*?)(?::(\d*))?$/.exec(text.trim());
  return { words: name.toLowerCase().split(/\s+/).filter(Boolean), line: Number(line) || null };
}

/** How well a word matches a file, or 0: whole name, start of name, inside it, inside the path, then scattered letters. */
function score(file, word) {
  const { lower, at } = file, inName = lower.indexOf(word, at);
  if (inName >= 0) {
    const edge = inName === at || /[^a-z0-9]/.test(lower[inName - 1]);
    return (inName === at ? 900 : edge ? 700 : 500) + (lower[inName + word.length] === "." || inName + word.length === lower.length ? 80 : 0);
  }
  if (lower.includes(word)) return 300;
  for (const from of [at, 0]) {
    let pos = from - 1, gaps = 0, first = -1;
    for (const char of word) {
      const next = lower.indexOf(char, pos + 1);
      if (next < 0) { pos = -1; first = -2; break; }
      if (first < 0) first = next; else gaps += next - pos - 1;
      pos = next;
    }
    if (first >= 0) return Math.max(1, (from ? 250 : 100) - gaps);
  }
  return 0;
}

/** The best matches, best first; shorter paths win ties. */
export function search(files, words, limit = 100) {
  const found = [];
  for (const file of files) {
    let total = 0;
    for (const word of words) {
      const points = score(file, word);
      if (!points) { total = 0; break; }
      total += points;
    }
    if (total) found.push({ file, total: total - file.lower.length / 10 });
  }
  return found.sort((a, b) => b.total - a.total).slice(0, limit).map(x => x.file);
}

export const entry = (root, path) => ({ root, path, lower: path.toLowerCase(), at: path.lastIndexOf("/") + 1 });
