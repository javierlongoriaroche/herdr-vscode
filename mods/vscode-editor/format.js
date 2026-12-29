import { exec, shared, setShared } from "herdr";

/** Whether saving also runs Prettier. Off until turned on. */
export const formats = () => shared("vscode.prettier") === true;
export const toggleFormats = () => setShared("vscode.prettier", !formats());

// Uses the project's own Prettier, and only where the project has a configuration for it.
const PRETTIER = `
file=$1 dir=$(dirname "$1") conf= bin=
while :; do
  if [ -z "$conf" ]; then
    for c in "$dir"/.prettierrc "$dir"/.prettierrc.* "$dir"/prettier.config.*; do [ -f "$c" ] && conf=$dir; done
    [ -f "$dir/package.json" ] && grep -qE '"prettier"[[:space:]]*:[[:space:]]*[{]' "$dir/package.json" && conf=$dir
  fi
  [ -z "$bin" ] && [ -x "$dir/node_modules/.bin/prettier" ] && bin=$dir/node_modules/.bin/prettier
  [ "$dir" = / ] && break
  dir=$(dirname "$dir")
done
[ -n "$conf" ] && [ -n "$bin" ] || exit 44
cd "$(git -C "$conf" rev-parse --show-toplevel 2>/dev/null || printf %s "$conf")" && exec "$bin" --ignore-unknown "$file"`;

/** Formats a file as saved on disk: { text }, { error }, or null when Prettier doesn't handle it. */
export async function format(file) {
  let r;
  try { r = await exec("sh", ["-c", PRETTIER, "prettier", file], { timeout: 20000 }); } catch (error) { return { error: String(error?.message ?? error) }; }
  if (r.code === 44) return null;
  if (r.code !== 0) return { error: (r.stderr.split("\n").find(l => l.trim()) ?? `código ${r.code}`).replace(/^\[error\]\s*/, "").replace(`${file}: `, "").slice(0, 300) };
  // An ignored or unknown file comes out empty.
  return r.stdout.trim() ? { text: r.stdout } : null;
}

/** The one stretch that changes between two texts: { start, end, text }, or null when they're equal. */
export function change(from, to) {
  if (from === to) return null;
  let start = 0, a = from.length, b = to.length;
  while (start < a && start < b && from[start] === to[start]) start++;
  while (a > start && b > start && from[a - 1] === to[b - 1]) { a--; b--; }
  return { start, end: a, text: to.slice(start, b) };
}

/** Where a position ends up after a change: inside it, after as many visible characters as before. */
export function follow(at, from, { start, end, text }) {
  if (at <= start) return at;
  if (at >= end) return at + text.length - (end - start);
  let left = from.slice(start, at).replace(/\s/g, "").length, i = 0;
  while (i < text.length && left > 0) if (/\S/.test(text[i++])) left--;
  return start + i;
}
