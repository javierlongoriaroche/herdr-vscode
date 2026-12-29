/** Herdr has no TypeScript coloring, and its JavaScript one paints typed code as if it were text. D's is the closest it has. */
const LANG = { ts: "d", tsx: "d", mts: "d", cts: "d", js: "d", jsx: "d", mjs: "d", cjs: "d", prisma: "d", yml: "yaml", mermaid: "yaml", toml: "rb", tf: "rb", jsonc: "json",
  scss: "css", less: "css", svelte: "html", vue: "html", hbs: "html", mjml: "html", svg: "xml", markdown: "md", mdx: "md", dockerfile: "sh", env: "sh", bash: "sh", zsh: "sh" };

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
 * @returns Its language, and the most lines it can have before typing gets slow.
 */
export function languageOf(name, text) {
  const low = name.toLowerCase(), ext = low.includes(".") ? low.split(".").pop() : low;
  const language = /^\.env(\.|$)/.test(low) ? "sh" : low.startsWith("dockerfile") ? "sh" : LANG[ext] ?? ext;
  // C# never spills, but it takes twice as long.
  return language === "d" && spills(text) ? { language: "cs", most: 400 } : { language, most: 800 };
}
