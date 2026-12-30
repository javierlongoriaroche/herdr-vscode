import { div } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { closeOverlay, openOverlay, props, run, spaces } from "herdr";

let last = 0;

/** True for the second click of a double one: by then, the next row is under the pointer. */
function again() {
  const now = Date.now(), soon = now - last < 700;
  last = now;
  return soon;
}

const busy = status => status === "working" || status === "blocked";

/** Ends an agent and its helpers. A space's last tab gets a new terminal first, as Herdr would close the space with it. */
export function end({ pane, tab, space, helper }) {
  if (helper) { run("terminal.kill", { terminal: helper }); return; }
  const home = spaces().find(s => s.id === space);
  if (home?.tabs.length === 1 && home.tabs[0].id === tab && home.tabs[0].panes === 1) run("tab.new", { space, folder: home.folder, focus: false });
  run("pane.close", { pane });
}

const ask = (title, detail, target) => openOverlay({ mod: "vscode-agents", kind: "dialog", width: 430, height: 175, props: { ask: { title, detail, target } } });

/** Closes an agent from the list. It asks first if that would cut some work short. */
export function closeAgent(agent, title, helpers) {
  if (again()) return;
  const target = { pane: agent.pane, tab: agent.tab, space: agent.space }, working = helpers.filter(k => busy(k.status)).length;
  const why = agent.status === "blocked" ? "Está esperando una respuesta tuya." : agent.status === "working" ? "Está trabajando, y lo que tenga a medias se parará."
    : working ? `Tiene ${working === 1 ? "un ayudante" : `${working} ayudantes`} trabajando, y también se cerrará${working === 1 ? "" : "n"}.` : null;
  if (why) ask(title, why, target); else end(target);
}

/** Closes a helper of an agent. */
export function closeHelper(terminal, status) {
  if (again()) return;
  const target = { helper: terminal.address };
  if (busy(status)) ask(terminal.name || terminal.template || terminal.program?.name || terminal.address, "Está trabajando, y lo que tenga a medias se parará.", target); else end(target);
}

/** The question before closing. */
export class AskClose {
  constructor(question, cx) {
    this.question = question;
    this.focus = cx.focus_handle();
    this.focus.focus();
  }

  go() {
    const { target } = this.question;
    closeOverlay(props().overlay);
    end(target);
  }

  render(t) {
    const close = () => closeOverlay(props().overlay);
    const button = (id, label, main, action) => div().id(id).h(30).px(12).flex().items_center().rounded(5).cursor_pointer().bg(main ? t.solid : t.raised).text_color(main ? t.solid_foreground : t.foreground).hover(s => s.opacity(0.85)).on_click(action).child(label);
    return v_flex().id("ask-agent").track_focus(this.focus).size_full().p(18).gap(10).bg(t.popover).text_size(13).text_color(t.muted)
      .on_key_down((e, cx) => { if (e.key === "enter") this.go(); else if (e.key === "escape") close(); else return; cx.stop_propagation(); })
      .child(div().text_size(14.5).font_semibold().text_color(t.foreground).truncate().child(`¿Cerrar «${this.question.title}»?`))
      .child(div().flex_1().child(this.question.detail))
      .child(h_flex().justify_end().gap(8).child(button("ask-cancel", "Cancelar", false, close)).child(button("ask-go", "Cerrar el agente", true, () => this.go())));
  }
}
