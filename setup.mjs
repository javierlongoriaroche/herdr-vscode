/** Installs, updates, removes or exports this Herdr setup. It only touches what is its own, and keeps a copy of what it replaces. */
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = dirname(fileURLToPath(import.meta.url)), APP = process.env.HERDR_APP_HOME ?? join(homedir(), ".config/herdr-app"), BIN = join(homedir(), ".local/bin");
const LAYOUT = "layouts/vscode.json", THEME = "themes/kimbie-dark.json", SECTION = "layout:vscode";
/** Herdr gives this key to terminals, before any layout. Here it searches the files, so terminals keep it only in other layouts. */
const FIND = "ctrl-shift-f", FIND_IN_TERMINAL = "terminal.search";
/** Herdr writes these in every mod folder for the editor's help; they aren't part of the setup. */
const GENERATED = ["gpui-kit.d.ts", "jsconfig.json"];
/** The mods that ship with Herdr and this layout draws with. */
const SHIPPED = ["sheet-side", "sheet-pane", "workspace-chrome", "pane", "menu", "new-menu"];

const HELP = `Uso: ./install.sh [opción]

  (nada)                instala o actualiza la configuración y la activa
  --no-theme            instala sin cambiar tu tema de color
  --account <nombre>    añade otra cuenta de Claude Code: ~/.claude-<nombre>
  --uninstall           quita la configuración y vuelve a la disposición de Herdr
  --export              copia a este repo los cambios hechos en este ordenador
  --help                muestra esta ayuda`;

const say = (text) => console.log(text);
const fail = (text) => { console.error(`Error: ${text}`); process.exit(1); };
const mods = (root) => existsSync(join(root, "mods")) ? readdirSync(join(root, "mods")).filter(name => name.startsWith("vscode-")).sort() : [];
const has = (command) => spawnSync("sh", ["-c", `command -v "$1"`, "sh", command]).status === 0;

function readJson(file, or) {
  if (!existsSync(file)) return or;
  try { return JSON.parse(readFileSync(file, "utf8")); } catch { return fail(`${file} no es un JSON válido. Corrígelo y vuelve a probar.`); }
}

/** Replaces a file in one step, so Herdr never reads half of it. */
function writeJson(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${file}.tmp`, file);
}

const copyMod = (from, to) => { rmSync(to, { recursive: true, force: true }); cpSync(from, to, { recursive: true, filter: path => !GENERATED.includes(path.split("/").pop()) }); };

const herdr = (...args) => spawnSync(existsSync(join(BIN, "herdr-app")) ? join(BIN, "herdr-app") : "herdr-app", args, { encoding: "utf8", timeout: 30000 });
const running = () => herdr("status").status === 0;

function needHerdr() {
  if (!has("herdr-app") && !existsSync(join(BIN, "herdr-app"))) fail("no encuentro Herdr. Instálalo desde https://herdr.dev, ábrelo una vez y vuelve a probar.");
  const missing = SHIPPED.filter(name => !existsSync(join(APP, "mods", name)));
  if (missing.length) fail(`faltan piezas de Herdr en ${APP} (${missing.join(", ")}). Abre Herdr una vez, o actualízalo, y vuelve a probar.`);
}

const BEFORE = join(APP, "backups", "vscode-before.json");

/** Notes the look and the key that installing changes, so that uninstalling can put them back. Only the first time. */
function remember(keys, settings) {
  if (existsSync(BEFORE) || existsSync(join(APP, LAYOUT))) return;
  writeJson(BEFORE, { appearance: settings.appearance ?? null, theme: settings.theme ?? null, find: keys.terminal?.[FIND] ?? null });
}

/** Copies what is about to change to a folder with today's date. */
function backup() {
  const folder = join(APP, "backups", `vscode-${new Date().toISOString().replace(/[:.]/g, "-")}`), files = ["keys.json", "settings.json", "programs.json", LAYOUT, THEME, ...mods(APP).map(name => `mods/${name}`)].filter(file => existsSync(join(APP, file)));
  for (const file of files) { mkdirSync(dirname(join(folder, file)), { recursive: true }); cpSync(join(APP, file), join(folder, file), { recursive: true, filter: path => !GENERATED.includes(path.split("/").pop()) }); }
  say(`Copia de seguridad: ${folder}`);
}

/** The TypeScript the editor asks for definitions, uses and types. It has a folder of its own, away from any project. */
const TOOLS = join(APP, "tools", "typescript"), TYPESCRIPT = "7.1.2";

/** Closes the TypeScript server left open, if the noted process is still ours. */
function endTypes() {
  const { pid } = readState(join(TOOLS, "server.json"));
  try { if (pid && readFileSync(`/proc/${pid}/cmdline`, "utf8").includes("vscode-types/bridge.cjs")) process.kill(pid, "SIGTERM"); } catch {}
}
function readState(file) { try { return JSON.parse(readFileSync(file, "utf8")) ?? {}; } catch { return {}; } }

/** Downloads TypeScript when it isn't there yet. Without it, everything else works the same. */
function installTypes() {
  if (readState(join(TOOLS, "node_modules/typescript/package.json")).version === TYPESCRIPT) return;
  say("Descargando TypeScript (unos 35 MB)...");
  mkdirSync(TOOLS, { recursive: true, mode: 0o700 });
  const args = ["install", "--prefix", TOOLS, "--ignore-scripts", "--no-audit", "--no-fund", "--save-exact", `typescript@${TYPESCRIPT}`];
  const done = spawnSync("npm", args, { encoding: "utf8", timeout: 180000, cwd: TOOLS });
  if (done.status !== 0) say(`Aviso: no se ha podido descargar TypeScript. F12 buscará por nombre. Para probar otra vez: npm ${args.join(" ")}`);
}

function install(theme) {
  needHerdr();
  const keys = readJson(join(APP, "keys.json"), {}), settings = readJson(join(APP, "settings.json"), {});
  backup();
  remember(keys, settings);
  for (const name of mods(APP)) if (!mods(REPO).includes(name)) say(`Aviso: ${name} no es de este repo; lo dejo como está.`);
  endTypes();
  for (const name of mods(REPO)) copyMod(join(REPO, "mods", name), join(APP, "mods", name));
  installTypes();
  mkdirSync(join(APP, "themes"), { recursive: true });
  cpSync(join(REPO, THEME), join(APP, THEME));
  cpSync(join(REPO, LAYOUT), join(APP, LAYOUT));
  // The person's own changes to these shortcuts stay.
  const ours = readJson(join(REPO, "keys.json"), {})[SECTION];
  const { [FIND]: find, ...terminal } = keys.terminal ?? {}, moves = find === FIND_IN_TERMINAL;
  writeJson(join(APP, "keys.json"), { ...keys, ...(moves ? { global: { [FIND]: find, ...keys.global }, terminal } : {}), [SECTION]: { ...ours, ...keys[SECTION] } });
  if (theme) writeJson(join(APP, "settings.json"), { ...settings, appearance: "dark", theme: { light: typeof settings.theme === "string" ? "paper" : settings.theme?.light ?? "paper", dark: "kimbie-dark" } });
  say(`Instalados ${mods(REPO).length} módulos, la disposición «vscode» y el tema Kimbie Dark.`);
  if (running()) {
    const result = herdr("do", "layout.switch", JSON.stringify({ name: "vscode" }));
    say(result.status === 0 ? "Herdr ya la está usando." : "Para activarla, pulsa Ctrl+Mayús+L en Herdr hasta llegar a «vscode».");
  } else say("Abre Herdr y pulsa Ctrl+Mayús+L hasta llegar a «vscode».");
  for (const [command, use] of [["git", "los cambios, la búsqueda y F12"], ["gio", "enviar archivos y sesiones a la papelera"], ["claude", "las sesiones de Claude"]]) if (!has(command)) say(`Aviso: no encuentro «${command}», que hace falta para ${use}.`);
}

function uninstall() {
  needHerdr();
  const keys = readJson(join(APP, "keys.json"), {}), settings = readJson(join(APP, "settings.json"), {});
  backup();
  if (running()) herdr("do", "layout.switch", JSON.stringify({ name: "main" }));
  endShells();
  endTypes();
  rmSync(TOOLS, { recursive: true, force: true });
  for (const name of mods(REPO)) rmSync(join(APP, "mods", name), { recursive: true, force: true });
  for (const file of [LAYOUT, THEME]) rmSync(join(APP, file), { force: true });
  delete keys[SECTION];
  const before = readJson(BEFORE, {});
  if (before.find && keys.global?.[FIND] === before.find) { delete keys.global[FIND]; keys.terminal = { ...keys.terminal, [FIND]: before.find }; }
  writeJson(join(APP, "keys.json"), keys);
  if (settings.theme?.dark === "kimbie-dark") {
    for (const name of ["appearance", "theme"]) if (before[name]) settings[name] = before[name]; else delete settings[name];
    writeJson(join(APP, "settings.json"), settings);
  }
  rmSync(BEFORE, { force: true });
  say("Configuración quitada. Tus terminales, espacios y sesiones siguen igual.");
}

/** Adds a Claude account that keeps its settings and sessions in its own folder. */
function account(name) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(name ?? "")) fail("el nombre de la cuenta solo puede llevar minúsculas, números y guiones. Ejemplo: --account trabajo");
  const command = `claude-${name}`, file = join(BIN, command), programs = readJson(join(APP, "programs.json"), {});
  if (existsSync(file)) say(`${file} ya existe; lo dejo como está.`);
  else {
    mkdirSync(BIN, { recursive: true });
    writeFileSync(file, `#!/bin/sh\nCLAUDE_CONFIG_DIR="$HOME/.claude-${name}" exec claude "$@"\n`);
    chmodSync(file, 0o755);
  }
  if (!programs.programs?.[command]) writeJson(join(APP, "programs.json"), { ...programs, programs: { ...programs.programs, [command]: { name: `Claude (${name})`, run: [command] } } });
  say(`Cuenta lista. Ejecuta «${command}» una vez en una terminal para iniciar sesión.`);
}

/** Ends the terminals of the panel under the editor: without this setup nothing shows them. */
function endShells() {
  const hc = (...args) => spawnSync(existsSync(join(BIN, "hc")) ? join(BIN, "hc") : "hc", args, { encoding: "utf8", timeout: 10000 });
  const read = (...args) => { try { return JSON.parse(hc(...args).stdout); } catch { return null; } };
  for (const { address } of read("ls", "--json")?.terminals ?? []) if (read("get", address, "--json")?.labels?.["vscode.panel"]) hc("kill", address);
}

/** The layout without what each person's clicks leave in it: sizes, hidden parts, shown views and the panel's terminal. */
function cleanLayout(now, before) {
  const known = new Map(), learn = node => { known.set(node.id, node); node.children?.forEach(learn); };
  learn(before);
  const clean = node => {
    const old = known.get(node.id);
    if (old) for (const field of ["size", "hidden", "active"]) if (field in old) node[field] = old[field]; else delete node[field];
    if (node.content?.terminal) node.content = old?.content ?? { mod: "vscode-chrome", props: { part: "shell" } };
    if (node.children) node.children = node.children.map(clean);
    return Object.fromEntries([...new Set([...Object.keys(old ?? {}), ...Object.keys(node)])].filter(key => key in node).map(key => [key, node[key]]));
  };
  // Herdr writes 0.15 back as 0.15000000596046448.
  return JSON.parse(JSON.stringify(clean(now)), (_key, value) => typeof value === "number" ? Number(value.toFixed(6)) : value);
}

function exportHere() {
  if (!mods(APP).length) fail(`no hay nada que exportar en ${APP}.`);
  for (const name of mods(REPO)) if (!mods(APP).includes(name)) rmSync(join(REPO, "mods", name), { recursive: true });
  for (const name of mods(APP)) copyMod(join(APP, "mods", name), join(REPO, "mods", name));
  cpSync(join(APP, THEME), join(REPO, THEME));
  writeJson(join(REPO, LAYOUT), cleanLayout(readJson(join(APP, LAYOUT)), readJson(join(REPO, LAYOUT))));
  writeJson(join(REPO, "keys.json"), { [SECTION]: readJson(join(APP, "keys.json"), {})[SECTION] ?? {} });
  say("Repo actualizado. Revisa los cambios con «git diff» antes de subirlos.");
}

const [option, value, ...rest] = process.argv.slice(2);
if (rest.length || (value && option !== "--account")) fail(`no entiendo las opciones.\n\n${HELP}`);
if (!option) install(true);
else if (option === "--no-theme") install(false);
else if (option === "--uninstall") uninstall();
else if (option === "--account") account(value);
else if (option === "--export") exportHere();
else if (option === "--help" || option === "-h") say(HELP);
else fail(`no conozco «${option}».\n\n${HELP}`);
