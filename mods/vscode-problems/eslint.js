import { exec } from "herdr";

export const CHECKS = /\.([cm]?[jt]sx?|vue|svelte)$/;

// Runs the project's own ESLint from the folder with its configuration, without fixing or caching anything.
const ESLINT = `
file=$1 dir=$(dirname "$1") conf= bin=
while :; do
  if [ -z "$conf" ]; then
    for c in "$dir"/.eslintrc "$dir"/.eslintrc.* "$dir"/eslint.config.*; do [ -f "$c" ] && conf=$dir; done
    [ -f "$dir/package.json" ] && grep -q '"eslintConfig"' "$dir/package.json" && conf=$dir
  fi
  [ -z "$bin" ] && [ -x "$dir/node_modules/.bin/eslint" ] && bin=$dir/node_modules/.bin/eslint
  [ "$dir" = / ] && break
  dir=$(dirname "$dir")
done
[ -n "$conf" ] || exit 44
[ -n "$bin" ] || exit 45
cd "$conf" && exec "$bin" -f json "$file"`;

/** Reads ESLint's JSON into rows, errors first. */
export function parse(text) {
  const all = JSON.parse(text).flatMap(f => f.messages);
  return all.map(m => ({
    error: m.severity === 2 || Boolean(m.fatal), text: m.message.split("\n")[0], rule: m.ruleId ?? "", line: m.line ?? 1, column: m.column ?? 1,
    length: m.endLine === m.line && m.endColumn > m.column ? m.endColumn - m.column : 0,
  })).sort((a, b) => b.error - a.error || a.line - b.line || a.column - b.column);
}

/** Checks one file as saved on disk: { problems } or { note } saying why it couldn't. */
export async function lint(file, on) {
  if (!CHECKS.test(file)) return { note: "ESLint solo revisa archivos de JavaScript y TypeScript" };
  try {
    const r = await exec("sh", ["-c", ESLINT, "eslint", file], { on, timeout: 90000 });
    if (r.code === 44) return { note: "Este proyecto no tiene configuración de ESLint" };
    if (r.code === 45) return { note: "ESLint no está instalado en este proyecto" };
    if (r.code > 1) return { note: `ESLint ha fallado: ${(r.stderr.split("\n").filter(l => l.trim()).slice(0, 2).join(" ") || `código ${r.code}`).slice(0, 400)}` };
    return { problems: parse(r.stdout) };
  } catch (error) { return { note: `No se ha podido ejecutar ESLint: ${error?.message ?? error}` }; }
}
