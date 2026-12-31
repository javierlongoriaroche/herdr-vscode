/** Herdr has no TypeScript coloring, and its JavaScript one paints typed code as if it were text. Go's is the closest it has, and the fastest. */
const SCRIPT = new Set(["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"]);
const LANG = { prisma: "d", yml: "yaml", mermaid: "yaml", toml: "rb", tf: "rb", jsonc: "json",
  scss: "css", less: "css", svelte: "html", vue: "html", hbs: "html", mjml: "html", svg: "xml", markdown: "md", mdx: "md", dockerfile: "sh", env: "sh", bash: "sh", zsh: "sh" };

/** Whether Go would read part of a file as text or a comment: a quote inside a regular expression goes on to the next lines, and nothing escapes a backtick. */
function spillsGo(text) {
  const next = /\/\/|\/\*|["'`]/g;
  for (let found; (found = next.exec(text));) {
    const [open] = found;
    let end;
    if (open === "//") end = text.indexOf("\n", next.lastIndex);
    else if (open === "/*") { end = text.indexOf("*/", next.lastIndex); if (end < 0) return true; end += 2; }
    else if (open === "`") { end = text.indexOf("`", next.lastIndex); if (end < 0) return true; end++; }
    else {
      end = next.lastIndex;
      while (end < text.length && text[end] !== open && text[end] !== "\n") end += text[end] === "\\" ? 2 : 1;
      if (text[end] !== open) return true;
      end++;
    }
    if (end < 0) return false;
    next.lastIndex = end;
  }
  return false;
}

/** Whether D would read the end of a file as text or a comment, because of a quote or a slash it understands differently. */
function spills(text) {
  let at = 0;
  while (at < text.length) {
    const char = text[at], pair = text.slice(at, at + 2);
    if (pair === "/+") return true;
    let end;
    if (pair === "//") end = text.indexOf("\n", at);
    else if (pair === "/*") end = text.indexOf("*/", at + 2);
    else if (char === "`") end = text.indexOf("`", at + 1);
    else if (char === '"' || char === "'") {
      end = at + 1;
      while (end < text.length && text[end] !== char) end += text[end] === "\\" ? 2 : 1;
      if (end >= text.length) end = -1;
    } else { at += char === "\\" ? 2 : 1; continue; }
    if (end < 0) return pair !== "//";
    at = end + (pair === "/*" ? 2 : 1);
  }
  return false;
}

/**
 * The coloring a file gets.
 * @returns Its language, the most lines it can have before typing gets slow, and whether it's a script colored as Go.
 */
export function languageOf(name, text) {
  const low = name.toLowerCase(), ext = low.includes(".") ? low.split(".").pop() : low;
  if (SCRIPT.has(ext) && !spillsGo(text)) return { language: "go", most: 2000, script: true };
  const language = SCRIPT.has(ext) ? "d" : /^\.env(\.|$)/.test(low) ? "sh" : low.startsWith("dockerfile") ? "sh" : LANG[ext] ?? ext;
  // C# never spills, but it takes twice as long.
  return language === "d" && spills(text) ? { language: "cs", most: 400 } : { language, most: 800 };
}
