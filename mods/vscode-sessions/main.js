import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { exec, spaces, panes, shared, setShared, run, theme, checking, window, layout, notify, appHome, props, openOverlay, closeOverlay } from "herdr";

const FEW = 60;

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) { const found = find(child, id); if (found) return found; }
  return null;
}

const plain = (text) => text.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");

/** The heading a date goes under. */
function period(at) {
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const days = (day.getTime() - at) / 86400000;
  return days <= 0 ? "Hoy" : days <= 1 ? "Ayer" : days <= 7 ? "Últimos 7 días" : days <= 30 ? "Últimos 30 días" : "Más antiguas";
}

function ago(at) {
  const s = (Date.now() - at) / 1000;
  return s < 3600 ? `${Math.max(1, Math.round(s / 60))} min` : s < 86400 ? `${Math.round(s / 3600)} h` : s < 86400 * 60 ? `${Math.round(s / 86400)} d` : `${Math.round(s / 86400 / 30)} meses`;
}

/** Renames or deletes a session. */
async function change(...args) {
  const result = await exec("node", [`${appHome()}/mods/vscode-sessions/change.cjs`, ...args], { timeout: 60000 });
  if (result.code) notify({ title: args[0] === "rename" ? "No se ha podido cambiar el nombre" : "No se ha podido eliminar la sesión", body: result.stderr.trim().split("\n").pop() });
}

/** Asks before sending a session to the trash. */
class AskDelete {
  constructor(session, cx) {
    this.session = session;
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  /** The panel does the work: what this dialog starts ends when it closes. */
  go() {
    setShared("vscode.sessions.delete", { file: this.session.file, at: Date.now() });
    closeOverlay(props().overlay);
  }

  render(t) {
    const close = () => closeOverlay(props().overlay);
    const button = (id, label, main, action) => div().id(id).h(30).px(12).flex().items_center().rounded(5).cursor_pointer().bg(main ? t.solid : t.raised).text_color(main ? t.solid_foreground : t.foreground).hover(s => s.opacity(0.85)).on_click((_e, cx) => action(cx)).child(label);
    return v_flex().id("ask-session").track_focus(this.focus).size_full().p(18).gap(10).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => { if (e.key === "enter") this.go(cx); else if (e.key === "escape") close(); else return; cx.stop_propagation(); })
      .child(div().text_size(14.5).font_semibold().text_color(t.foreground).truncate().child(`¿Eliminar «${this.session.title}»?`))
      .child(div().flex_1().child("Se mueve a la papelera la conversación entera. Puedes restaurarla desde allí."))
      .child(h_flex().justify_end().gap(8).child(button("ask-cancel", "Cancelar", false, close)).child(button("ask-go", "Mover a la papelera", true, cx => this.go(cx))));
  }
}

/** The past Claude sessions of the account each space uses, in the agents' panel. */
export default class Sessions extends View {
  init(_props, cx) {
    if (props()?.ask) { this.ask = new AskDelete(props().ask, cx); return; }
    this.accounts = null;
    this.most = FEW;
    this.at = 0;
    this.input = InputState.new({ placeholder: "Buscar sesiones" });
    this.input.on("change", (_e, cx) => { this.at = 0; this.most = FEW; cx.notify(); });
    if (!checking()) cx.timer.every(300, cx => this.look(cx));
  }

  /** Reads the sessions when the panel opens, and now and then while it's showing. */
  look(cx) {
    const shown = find(layout(), "agent-views")?.active === "sessions";
    if (shown && !this.shown) { this.read = 0; this.at = 0; this.most = FEW; this.input.set_value(""); this.input.focus(); }
    this.shown = shown;
    const asked = shared("vscode.sessions.delete");
    if (asked) {
      setShared("vscode.sessions.delete", null);
      // An old request, left by a closed window, doesn't count.
      if (Date.now() - asked.at < 5000) this.change(cx, "delete", asked.file);
      this.input.focus();
    }
    if (!shown || this.busy || this.renaming || this.changing || window()?.active === false || Date.now() - (this.read ?? 0) < 15000) return;
    this.busy = true;
    this.stale = false;
    cx.spawn(async cx => {
      try {
        const result = await exec("node", [`${appHome()}/mods/vscode-sessions/list.cjs`], { timeout: 20000 });
        if (result.code) throw new Error(result.stderr.trim().split("\n").pop());
        if (!this.stale && !this.changing) this.accounts = JSON.parse(result.stdout);
        this.error = null;
      } catch (error) { this.error = `No se han podido leer las sesiones: ${error?.message ?? error}`; }
      this.read = this.stale || this.changing ? 0 : Date.now();
      this.busy = false;
      cx.notify();
    });
  }

  /** A space's account: the one picked for it, the one it has open, the one its name mentions, or the main one. */
  account(space) {
    const all = this.accounts ?? [], picked = shared("vscode.sessions")?.[space?.id];
    const tabs = new Set((space?.tabs ?? []).map(tab => tab.id)), here = new Set(panes().filter(p => p.terminal && tabs.has(p.tab)).map(p => p.terminal));
    return all.find(a => a.name === picked) ?? all.find(a => a.sessions.some(s => s.live?.terminal && here.has(s.live.terminal)))
      ?? all.find(a => a.name !== "claude" && plain(space?.name ?? "").includes(a.name.replace("claude-", ""))) ?? all[0];
  }

  /** The sessions to show: the search's words can be in the title, the first message or the folder. */
  matches(account) {
    const words = plain(this.input.value()).split(/\s+/).filter(Boolean);
    return (account?.sessions ?? []).filter(s => { const text = plain(`${s.title} ${s.prompt} ${s.cwd?.split("/").pop() ?? ""}`); return words.every(word => text.includes(word)); });
  }

  /** Changes a session and reads the list again. A list being read meanwhile could still have it as it was. */
  change(cx, ...args) {
    if (args[0] === "delete") for (const a of this.accounts ?? []) a.sessions = a.sessions.filter(s => s.file !== args[1]);
    this.changing = true;
    cx.notify();
    cx.spawn(async () => { try { await change(...args); } finally { this.changing = false; this.stale = true; this.read = 0; } });
  }

  /** Turns a session's title into a text field. Enter saves; Esc or a click elsewhere leaves it as it was. */
  startRename(session, cx) {
    const input = InputState.new({ value: session.title });
    input.set_selected_range({ start: 0, end: session.title.length });
    this.renaming = { session, input };
    input.on("submit", (_e, cx) => this.endRename(true, cx));
    cx.timer.after(60, cx => {
      input.focus();
      input.on("blur", (_e, cx) => { if (this.renaming?.input === input) this.endRename(false, cx); });
      cx.notify();
    });
    cx.notify();
  }

  endRename(save, cx) {
    const { session, input } = this.renaming ?? {}, name = input?.value().replace(/\s+/g, " ").trim().slice(0, 200);
    this.renaming = null;
    if (save && name && name !== session.title) { session.title = name; this.change(cx, "rename", session.file, name); }
    if (session) this.input.focus();
    cx.notify();
  }

  /** Goes to a session's tab when it's open; otherwise resumes it in a new tab of this space. */
  open(session, account, space) {
    if (session.live) {
      const pane = panes().find(p => p.terminal === session.live.terminal);
      if (!pane) { notify({ title: "Esta sesión ya está abierta fuera de Herdr", body: "Ciérrala allí para poder continuarla aquí." }); return; }
      const owner = spaces().find(s => s.tabs.some(tab => tab.id === pane.tab));
      if (owner && !owner.active) run("space.select", { id: owner.id });
      run("tab.select", { id: pane.tab });
      run("pane.focus", { id: pane.pane });
    } else if (session.gone) {
      notify({ title: "No se puede continuar esta sesión", body: `Su carpeta ya no existe: ${session.cwd}` });
      return;
    } else {
      run("tab.new", { space: space.id, folder: session.cwd, argv: [...account.run, "--resume", session.id] });
      this.read = 0;
    }
    run("layout.select", { stack: "agent-views", child: "main" });
  }

  render() {
    if (this.ask) return this.ask.render(theme());
    const t = theme(), space = spaces().find(s => s.active), account = this.account(space), list = this.matches(account), shown = list.slice(0, this.most), at = Math.min(this.at, shown.length - 1);
    const pick = (name) => setShared("vscode.sessions", { ...(shared("vscode.sessions") ?? {}), [space.id]: name });
    const chip = (a) => div().id(`account-${a.name}`).px(8).h(22).flex().items_center().rounded(4).cursor_pointer().text_size(11.5).tooltip(`Usar la cuenta ${a.name} en este espacio`)
      .bg(a === account ? t.selected : t.background).text_color(a === account ? t.foreground : t.muted).hover(s => s.bg(t.hover)).on_click((_e, cx) => { pick(a.name); this.at = 0; this.most = FEW; cx.notify(); }).child(a.name);
    const tool = (id, icon, tip, action) => div().id(id).size(22).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_color(t.muted).hover(x => x.bg(t.raised).text_color(t.foreground)).tooltip(tip).accessibility_label(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); }).child(svg(icon).size(13));
    const row = (s, i) => {
      if (this.renaming?.session.id === s.id) return h_flex().id(`session-${s.id}`).h(40).flex_none().px(8).items_center()
        .child(Input.new(this.renaming.input).h(28).flex_1().px(7).rounded(4).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground));
      const tools = !s.live && (this.over === s.id || (i === at && !this.over));
      const here = s.live && panes().some(p => p.terminal === s.live.terminal), folder = s.cwd?.split("/").pop() ?? "";
      return h_flex().id(`session-${s.id}`).h(40).flex_none().px(8).gap(9).items_center().rounded(5).cursor_pointer().when(i === at, el => el.bg(t.selected)).when(i !== at, el => el.hover(x => x.bg(t.hover)))
        .tooltip([s.title, s.cwd, new Date(s.at).toLocaleString()].join("\n")).on_click(() => this.open(s, account, space)).on_hover((inside, cx) => { if (inside) this.over = s.id; else if (this.over === s.id) this.over = null; cx.notify(); })
        .child(div().size(7).rounded(4).flex_none().when(Boolean(s.live), el => el.bg(s.live.status === "busy" ? t.working : t.done)).when(!s.live, el => el.border_1().border_color(t.dim)))
        .child(v_flex().flex_1().min_w(0).child(div().truncate().text_color(s.gone ? t.dim : t.foreground).child(s.title))
          .child(div().truncate().text_size(11).text_color(t.dim).child(s.live ? `${folder} · ${here ? "abierta" : "abierta fuera de Herdr"}` : s.gone ? `${folder} · la carpeta ya no existe` : folder)))
        .when(tools, el => el.child(h_flex().flex_none().gap(2)
          .child(tool(`rename-${s.id}`, "mods/workspace-chrome/square-pen.svg", "Cambiar nombre", cx => this.startRename(s, cx)))
          .child(tool(`delete-${s.id}`, "mods/vscode-sessions/trash.svg", "Eliminar", () => openOverlay({ mod: "vscode-sessions", kind: "dialog", width: 430, height: 160, props: { ask: { file: s.file, title: s.title } } })))))
        .child(div().flex_none().text_size(11).text_color(t.dim).child(ago(s.at)));
    };
    const rows = [];
    let under = null;
    shown.forEach((s, i) => {
      const name = period(s.at);
      if (name !== under) rows.push(div().id(`period-${name}`).px(8).pt(rows.length ? 10 : 2).pb(3).flex_none().text_size(11).text_color(t.muted).child(name));
      under = name;
      rows.push(row(s, i));
    });
    const step = (by, cx) => { this.at = Math.max(0, Math.min(shown.length - 1, at + by)); cx.stop_propagation(); cx.notify(); };
    const back = () => run("layout.select", { stack: "agent-views", child: "main" });
    const empty = this.error ?? (!this.accounts ? "Leyendo las sesiones…" : this.input.value() ? "Ninguna sesión coincide" : "Esta cuenta no tiene sesiones");
    return v_flex().id("sessions").size_full().min_h(0).bg(t.background).text_color(t.foreground).text_size(12.8)
      .on_key_down((e, cx) => {
        if (this.renaming) { if (e.key === "escape") { cx.stop_propagation(); this.endRename(false, cx); } return; }
        if (e.key === "down") step(1, cx);
        else if (e.key === "up") step(-1, cx);
        else if (e.key === "enter" && shown[at]) { cx.stop_propagation(); this.open(shown[at], account, space); }
        else if (e.key === "escape") { cx.stop_propagation(); back(); }
      })
      .child(h_flex().h(36).flex_none().pl(14).pr(8).gap(6).items_center().child(div().flex_none().font_medium().child("Sesiones")).child(div().flex_1())
        .children((this.accounts ?? []).length > 1 ? this.accounts.map(chip) : [])
        .child(div().id("sessions-close").size(22).flex_none().flex().items_center().justify_center().rounded(4).cursor_pointer().text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
          .tooltip("Volver al chat (Esc)").accessibility_label("Volver al chat").on_click(back).child(svg("mods/pane/close.svg").size(12))))
      .child(h_flex().h(30).flex_none().mx(10).mb(6).px(8).gap(7).items_center().rounded(5).bg(t.input).child(svg("mods/workspace-chrome/search.svg").size(13).flex_none().text_color(t.dim))
        .child(Input.new(this.input).flex_1().h_full().text_size(12.8).text_color(t.foreground)))
      .child(v_flex().id("sessions-list").flex_1().min_h(0).overflow_y_scrollbar().px(6).pb(8).children(rows)
        .when(!rows.length, el => el.child(div().px(8).py(4).text_color(t.dim).child(empty)))
        .when(list.length > shown.length, el => el.child(div().id("sessions-more").px(8).py(8).cursor_pointer().text_color(t.accent).on_click((_e, cx) => { this.most += 100; cx.notify(); }).child(`Mostrar más (quedan ${list.length - shown.length})`))));
  }
}
