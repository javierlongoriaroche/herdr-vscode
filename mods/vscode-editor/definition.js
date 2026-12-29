const DECLARES = "function|class|interface|type|enum|const|let|var|namespace";
const MODIFIES = "public|private|protected|static|async|readonly|abstract|override|get|set|declare|export|default";
const WORDS = new Set("if else for while do switch case break continue return new this super typeof instanceof in of void delete await async yield throw try catch finally import from export default as extends implements true false null undefined string number boolean any unknown never object symbol bigint function class interface type enum const let var namespace public private protected static readonly abstract override".split(" "));
const FILES = ["*.ts", "*.tsx", "*.mts", "*.cts", "*.js", "*.jsx", "*.mjs", "*.cjs", "*.vue", "*.svelte"];
const escape = s => s.replace(/[$]/g, "\\$");

/**
 * The name under the cursor and what it hangs from: `repo.find` gives { word: "find", owner: "repo" }.
 * @returns Null when there is no name there, or it's part of the language.
 */
export function wordAt(text, at) {
  let start = at, end = at;
  while (start > 0 && /[\w$]/.test(text[start - 1])) start--;
  while (end < text.length && /[\w$]/.test(text[end])) end++;
  const word = text.slice(start, end);
  if (!/^[A-Za-z_$]/.test(word)) return null;
  const owner = /([\w$]+)\s*[?!]?\.\s*$/.exec(text.slice(Math.max(0, start - 200), start))?.[1] ?? null;
  if (WORDS.has(word) && !owner) return null;
  return { word, owner, start, line: text.slice(0, start).split("\n").length };
}

/** How surely a line defines a name: 1 a declaration, 2 a method, 3 a property, 4 maybe; 0 it doesn't. */
export function rank(line, word) {
  const w = escape(word), test = re => new RegExp(re).test(line);
  if (line.length > 400) line = line.slice(0, 400);
  if (/^\s*(\/\/|\*|\/\*|import\b)/.test(line)) return 0;
  if (test(`(^|[^\\w$.])(${DECLARES})\\s*\\*?\\s+${w}(?![\\w$])`)) return 1;
  const method = new RegExp(`^\\s*((?:(?:${MODIFIES})\\s+)*)\\*?${w}\\s*\\??\\s*(?:<.*>)?\\(`).exec(line);
  if (method) return method[1] || /\{\s*$/.test(line) || /\)\s*:\s*[^;]+;\s*$/.test(line) ? 2 : /\(\s*$/.test(line) ? 4 : 0;
  if (test(`(^|[\\s(,])(public|private|protected|static|readonly)\\s+${w}\\s*[?!]?\\s*[:=;]`)) return 3;
  if (test(`^\\s*${w}\\s*[?!]?\\s*(:|=(?![=>]))`) || test(`^\\s*${w}\\s*,?\\s*$`)) return 4;
  return 0;
}

const linesOf = (text, file, word) => text.split("\n").flatMap((line, i) => { const r = line.includes(word) ? rank(line, word) : 0; return r ? [{ file, line: i + 1, text: line, rank: r }] : []; });

/** Where a name comes into a file from: "./users.service", or null when it isn't imported. */
export function importOf(text, word) {
  if (!word) return null;
  for (const m of text.matchAll(/import\s+(?:type\s+)?([^;'"]+?)\s+from\s+['"]([^'"]+)['"]/g)) {
    const alias = new RegExp(`(?:^|[^\\w$])(?:([\\w$]+)\\s+as\\s+)?${escape(word)}(?![\\w$])(?!\\s+as\\b)`).exec(m[1]);
    if (alias) return { from: m[2], name: alias[1] && alias[1] !== "*" ? alias[1] : word };
  }
  return null;
}

/** The type something was declared with in this file: `private users: UsersService` or `new UsersService()`. */
export function typeOf(text, name) {
  const n = escape(name);
  return new RegExp(`(?:^|[^\\w$.])${n}\\s*[?!]?\\s*:\\s*(?:Promise<|Partial<|Readonly<)?([A-Z][\\w$]*)`, "m").exec(text)?.[1]
    ?? new RegExp(`(?:^|[^\\w$.])${n}\\s*=\\s*(?:await\\s+)?new\\s+([A-Z][\\w$]*)`, "m").exec(text)?.[1] ?? null;
}

/** Joins a relative import to the folder of the file it's in, without its extension. */
export function resolve(file, from) {
  const parts = file.split("/").slice(0, -1);
  for (const p of from.split("/")) if (p === "..") parts.pop(); else if (p !== ".") parts.push(p);
  return parts.join("/").replace(/\.[cm]?[jt]sx?$/, "");
}

/** Names a parameter or an unpacked variable: only looked for in the same file, above the cursor. */
function local(text, word, line) {
  const w = escape(word), all = text.split("\n").slice(0, line);
  for (let i = all.length - 1; i >= 0; i--) {
    if (!all[i].includes(word) || all[i].length > 400 || /^\s*(\/\/|\*|import\b)/.test(all[i])) continue;
    if (new RegExp(`(?:^|[^\\w$.])(?:const|let|var)\\s+(?:${w}(?![\\w$])|[{\\[][^=]*(?<![\\w$.])${w}(?![\\w$])[^=]*=)`).test(all[i])
      || new RegExp(`(?:[(,]\\s*|^\\s+)(?:\\.\\.\\.)?${w}\\s*\\??\\s*:\\s*[A-Za-z{(\\[]`).test(all[i]) && /[),]\s*[;{]?\s*$|=>|\)\s*:/.test(all[i])
      || new RegExp(`(?:^|[^\\w$.])${w}(?:\\s*,[\\w$\\s,]*)?\\)?\\s*=>`).test(all[i])) return { text: all[i], line: i + 1, rank: 1 };
  }
  return null;
}

/**
 * Picks the likeliest definitions, best first. One result means there's no doubt.
 * @param here The current file: { file, text, at }.
 * @param found Lines that may define the name, from the whole repo.
 * @param homes Files that declare the class or type the name hangs from.
 */
export function choose(here, target, found, homes = []) {
  const { word, owner, line } = target, seen = new Set();
  const list = [...linesOf(here.text, here.file, word), ...found.filter(f => f.file !== here.file)]
    .filter(f => !(f.file === here.file && f.line === line)).filter(f => { const k = `${f.file}:${f.line}`; return !seen.has(k) && seen.add(k); });
  const spec = f => Number(/\.(spec|test)\.|\/tests?\//.test(f.file));
  const sorted = xs => [...xs].sort((a, b) => spec(a) - spec(b) || a.rank - b.rank || a.file.split("/").length - b.file.split("/").length || a.file.localeCompare(b.file) || a.line - b.line);
  const best = xs => { const s = sorted(xs), top = s.filter(x => x.rank === s[0]?.rank); return top; };
  if (owner) {
    const members = list.filter(f => f.rank > 1 || new RegExp(`(function|class|enum|interface|type)\\s+${escape(word)}`).test(f.text));
    const inside = members.filter(f => homes.includes(f.file) || owner === "this" && f.file === here.file);
    if (inside.length) return best(inside);
    const sure = members.filter(f => f.rank < 4);
    return sorted(sure.length ? sure : members).slice(0, 200);
  }
  const imported = importOf(here.text, word);
  if (imported) {
    const others = list.filter(f => f.file !== here.file && f.rank === 1), shared = others.filter(f => /^\s*export\b/.test(f.text)), outside = shared.length ? shared : others;
    const base = imported.from.startsWith(".") ? resolve(here.file, imported.from) : null, tail = imported.from.split("/").slice(1).join("/").replace(/\.[cm]?[jt]sx?$/, "");
    const exact = outside.filter(f => base ? [base, `${base}/index`].includes(f.file.replace(/\.[cm]?[jt]sx?$/, "")) : tail && f.file.replace(/\.[cm]?[jt]sx?$/, "").endsWith(tail));
    if (exact.length) return exact;
    const under = base && outside.filter(f => f.file.startsWith(`${base}/`));
    if (under?.length) return sorted(under);
    if (outside.length) return sorted(outside);
  }
  const near = local(here.text, word, line - 1);
  if (near) return [{ ...near, file: here.file }];
  const own = list.filter(f => f.file === here.file && f.rank === 1);
  if (own.length) return own;
  return sorted(list.filter(f => f.rank < 4)).slice(0, 200);
}

const GREP = `cd "$1" || exit 2; word=$2; shift 2; exec git --no-optional-locks -c core.quotePath=false grep -nIwF --untracked --no-color -e "$word" -- "$@"`;

/** Lines of a repo that may define a name. Finding the plain word and sorting it out here is much quicker than a pattern. */
export async function definitions(exec, root, word, on) {
  const r = await exec("sh", ["-c", GREP, "grep", root, word, ...FILES], { on, timeout: 20000 });
  if (r.code > 1) throw new Error(r.stderr.trim() || "git grep ha fallado");
  const found = [];
  for (const row of r.stdout.split("\n")) {
    const a = row.indexOf(":"), b = row.indexOf(":", a + 1);
    if (b < 0 || b === a + 1) continue;
    const text = row.slice(b + 1, b + 401), n = rank(text, word);
    if (n) found.push({ file: `${root}/${row.slice(0, a)}`, line: Number(row.slice(a + 1, b)), text, rank: n });
  }
  return found;
}

/** The library an import comes from, or null when it's the repo's own code. */
async function libraryOf(exec, root, from, on) {
  if (!from || from.startsWith(".")) return null;
  const name = from.replace(/^node:/, "").split("/").slice(0, from.startsWith("@") ? 2 : 1).join("/");
  if (from.startsWith("node:")) return name;
  const r = await exec("sh", ["-c", 'd=$1; while [ "$d" != / ] && [ -n "$d" ]; do p="$d/node_modules/$2"; [ -L "$p" ] && exit 1; [ -d "$p" ] && exit 0; d=$(dirname "$d"); done; exit 1', "library", root, name], { on });
  return r.code === 0 ? name : null;
}

/** Finds where the name under the cursor is defined: { word, found, library? }, or null when there's no name there. */
export async function findDefinition(exec, here) {
  const target = wordAt(here.text, here.at);
  if (!target) return null;
  const { word, owner } = target, on = here.on;
  const top = await exec("git", ["-C", here.file.slice(0, here.file.lastIndexOf("/")) || "/", "rev-parse", "--show-toplevel"], { on });
  const root = top.code === 0 ? top.stdout.trim() : null;
  if (!root) return { word, found: choose(here, target, []) };
  const type = !owner || owner === "this" ? null : importOf(here.text, owner) || /^[A-Z]/.test(owner) ? owner : typeOf(here.text, owner);
  const came = importOf(here.text, type ?? (owner ? "" : word) ?? "");
  const [found, types, library] = await Promise.all([
    definitions(exec, root, (!owner && came?.name) || word, on),
    type ? definitions(exec, root, importOf(here.text, type)?.name ?? type, on) : [],
    came ? libraryOf(exec, root, came.from, on) : null,
  ]);
  if (library) return { word, found: [], library };
  const homes = type ? choose(here, { word: type, owner: null, line: 0 }, types).filter(f => f.rank === 1).map(f => f.file) : [];
  return { word, found: choose(here, target, found, homes) };
}
