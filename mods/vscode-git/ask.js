import { openOverlay } from "herdr";

/** The open questions, by number. The copy of this mod in the dialog answers through here. */
const asked = globalThis[Symbol.for("vscode.gitAsks")] ??= new Map();
let last = 0;

/**
 * Shows a question and waits for the answer.
 * @param spec { kind: "text" | "pick" | "confirm", title, body, value, placeholder, items, go, optional }
 * @returns The text, the picked item or true; null when it was closed without answering.
 */
export async function ask(cx, spec) {
  const id = `${Date.now()}-${++last}`, question = { spec, beat: Date.now() + 1500 };
  asked.set(id, question);
  const tall = spec.kind === "pick" ? 400 : spec.kind === "text" ? 185 : 200;
  openOverlay({ mod: "vscode-git", kind: "dialog", width: 480, height: tall, props: { ask: id } });
  // Closed some other way than with its buttons, the dialog just stops beating.
  while (question.answer === undefined && Date.now() - question.beat < 1500) await cx.sleep(50);
  asked.delete(id);
  return question.answer ?? null;
}

export const questionOf = (id) => asked.get(id);
