import { spaces, panes, focused, exec, home } from "herdr";

// Prints the workspace's outermost repo and those directly inside it.
const REPOS = `
top=$(git -C "$1" rev-parse --show-toplevel 2>/dev/null) || top=$1
while [ "$(dirname "$top")" != "$HOME" ] && up=$(git -C "$(dirname "$top")" rev-parse --show-toplevel 2>/dev/null) && [ "$up" != "$HOME" ]; do top=$up; done
printf '%s\\n' "$top"
for repo in "$top" "$top"/*/; do [ -e "\${repo%/}/.git" ] && printf '%s\\n' "\${repo%/}"; done; true`;
// Long lines and huge results are cut so a search never floods the panel.
const GREP = 'repo=$1; max=$2; shift 2; git -C "$repo" grep "$@" | head -n "$max" | LC_ALL=C cut -c1-700 | iconv -c -f UTF-8 -t UTF-8';
export const MAX = 2000;

const items = (text) => text.split(",").map(s => s.trim().replace(/^\.?\//, "").replace(/\/+$/, "")).filter(Boolean);

/** Git path filters for one repo from "src, *.ts, src/api"; null when none of them can be in it. */
export function filters(text, name, names, magic) {
  const out = [];
  let whole = false;
  const list = items(text);
  for (const item of list) {
    const [first, ...rest] = item.split("/");
    if (item === name) { whole = true; continue; }
    if (names.includes(first) && first !== name) continue;
    const path = name && first === name ? rest.join("/") : item, wide = name && first === name ? "" : "**/";
    out.push(`:(${magic}glob)${wide}${path}`, `:(${magic}glob)${wide}${path}/**`);
  }
  if (whole) return { whole: true, specs: [] };
  return !list.length || out.length ? { specs: out } : null;
}

function workspace() {
  const space = spaces().find(s => s.active), f = focused(), all = panes();
  const tabs = new Set((space?.tabs ?? []).map(x => x.id)), last = globalThis[Symbol.for("vscode.anchor")]?.get(space?.id);
  const pane = all.find(p => p.pane === f?.pane && p.cwd) ?? all.find(p => p.pane === last && p.cwd) ?? all.find(p => tabs.has(p.tab) && p.cwd);
  return { cwd: pane?.cwd || space?.folder || home(), on: space?.machine ?? null };
}

/** Searches the workspace's repos: { files: [{ root, path, hits: [{ line, text }] }], count, limited }. */
export async function grep(query) {
  const { cwd, on } = workspace();
  const [root, ...repos] = (await exec("sh", ["-c", REPOS, "repos", cwd], { on })).stdout.split("\n").filter(Boolean);
  if (!repos.length) throw new Error("Aquí no hay ningún repositorio de Git");
  const name = repo => repo === root ? "" : repo.slice(root.length + 1), names = repos.map(name).filter(Boolean);
  const flags = ["-nIz", "--no-color", "--untracked", query.regex ? "-P" : "-F", ...(query.matchCase ? [] : ["-i"]), ...(query.word ? ["-w"] : [])];
  let limited = false;
  const found = await Promise.all(repos.map(async repo => {
    const include = filters(query.include, name(repo), names, ""), exclude = filters(query.exclude, name(repo), names, "exclude,");
    if (!include || exclude?.whole) return [];
    const r = await exec("sh", ["-c", GREP, "grep", repo, String(MAX + 1), ...flags, "-e", query.text, "--", ...include.specs, ...(exclude?.specs ?? [])], { on });
    if (!r.stdout && /^fatal:/m.test(r.stderr)) throw new Error(r.stderr.replace(/^fatal: (-e option, )?/, "").trim());
    const files = new Map(), lines = r.stdout.split("\n").filter(Boolean);
    if (lines.length > MAX) { limited = true; lines.length = MAX; }
    for (const row of lines) {
      const [path, line, ...text] = row.split("\0");
      if (!text.length) continue;
      if (!files.has(path)) files.set(path, { root, path: (name(repo) ? `${name(repo)}/` : "") + path, hits: [] });
      files.get(path).hits.push({ line: Number(line), text: text.join("").replace(/\r$/, "") });
    }
    return [...files.values()];
  }));
  const files = found.flat();
  return { files, count: files.reduce((n, f) => n + f.hits.length, 0), limited };
}
