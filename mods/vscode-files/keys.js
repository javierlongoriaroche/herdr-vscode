import { appHome, readTextFile } from "herdr";

/** Binds a mod's own keys, and again whenever keys.json changes: Herdr drops them when it reads that file. */
export function keepKeys(cx, bindings) {
  cx.bind_keys(bindings);
  let seen, again = false;
  cx.timer.every(1000, cx => {
    cx.spawn(async cx => {
      const text = await readTextFile(`${appHome()}/keys.json`).catch(() => null), changed = seen !== undefined && text !== seen;
      seen = text;
      // Once more a second later, in case Herdr hadn't read it yet.
      if (changed || again) cx.bind_keys(bindings);
      again = changed;
    });
  });
}
