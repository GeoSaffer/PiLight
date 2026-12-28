// Languages. Every piece of interface text goes through t("English text"), and the English is the key: a
// language file (src/locales/<code>.json) maps it to the translation; a missing or empty one shows the English.
// `npm run i18n` collects every t("…") (and tr("…") in the Rust menus) into the files, keeps what's translated and
// says how much is left (docs/TRANSLATING.md).
//
// The language is read once, before the interface loads (main.tsx waits for loadLanguage before importing App),
// so text built when a module loads is translated too. A new choice applies the next time PiLight starts.
// Only the chosen language's file is loaded; English needs none.
//
// - Placeholders: t("Saved {name}", { name }) — translators keep {name} as it is.
// - Always a plain string literal inside t(…), so the script can find it: not t(someVariable), not t(`…${x}…`).
// - Same English, different meaning: add a note for translators after "||", t("Cut||layer type"). The note is
//   never shown; English shows the part before it.
import { syncRecentMenu } from "./recent";
import { invoke } from "@tauri-apps/api/core";
import progress from "../locales/progress.json";

/** The languages PiLight knows, in their own words. */
export const LANGUAGES: { code: string; name: string }[] = [
  { code: "en", name: "English" },
  { code: "cs", name: "Čeština" },
  { code: "da", name: "Dansk" },
  { code: "de", name: "Deutsch" },
  { code: "es", name: "Español" },
  { code: "fi", name: "Suomi" },
  { code: "fr", name: "Français" },
  { code: "he", name: "עברית" },
  { code: "it", name: "Italiano" },
  { code: "ru", name: "Русский" },
  { code: "sv", name: "Svenska" },
  { code: "uk", name: "Українська" },
  { code: "zh-CN", name: "简体中文" },
];
/** Shows every translated piece of text in look-alike accented letters, so text that isn't translated yet stands out. */
export const PSEUDO = "pseudo";

/** How much of each language is translated, 0–1 (written by `npm run i18n`). */
export const PROGRESS = progress as Record<string, number>;

type Loaders = Record<string, () => Promise<{ default: Record<string, string> }>>;
// Vite turns this into a loader per file; outside Vite (the esbuild-made test scripts) there's none: English only
let files: Loaders = {};
try {
  files = import.meta.glob<{ default: Record<string, string> }>("../locales/*.json");
} catch { /* not built by Vite */ }

let dict: Record<string, string> = {};
let lang = "en";

/** The English without a translators' note ("Cut||layer type" → "Cut"). */
const plain = (en: string) => {
  const i = en.indexOf("||");
  return i < 0 ? en : en.slice(0, i);
};

/** In a right-to-left language "10 mm/s" would read "mm/s 10": keep a number and its unit together, left to right
 *  (between a left-to-right isolate and its end). The numbers before it too: "400 × 400 mm", "1–4000 kHz", "X 5  Y 8 mm". */
const NUMBER = String.raw`[-+±]?\d+(?:[.,]\d+)*`;
const NUMBER_UNIT = new RegExp(String.raw`(?:\bX )?${NUMBER}(?:(?: ?[×–] ?|, | +Y )${NUMBER})* (?:(?:mm|in|cm|m)(?:\/(?:s|min|m))?(?![\w/])|(?:kHz|ns|dpi|DPI|W|A|MB|KB)(?!\w))`, "g");
export const bidi = (s: string) => (isRtl() ? s.replace(NUMBER_UNIT, "\u{2066}$&\u{2069}") : s);

/** The interface text in the language in use. */
export function t(en: string, vars?: Record<string, string | number>): string {
  const s = dict[en] || plain(en);
  return bidi(vars ? s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m)) : s);
}

/** The language in use, as a BCP 47 tag (for Intl number and date formats). */
export const language = () => (lang === PSEUDO ? "en" : lang);

/** Right-to-left interface languages (the page direction is set once, before the UI is imported). */
export const isRtl = () => ["he", "ar", "fa", "ur"].includes(language().split("-")[0].toLowerCase());

/** What "Match the system" (the choice until someone picks another) uses: the computer's first language
 *  PiLight supports, else English. Text not translated yet still shows in English. */
export function systemLanguage(): string {
  const want = (typeof navigator !== "undefined" ? navigator.languages ?? [navigator.language] : []).map((l) => l.toLowerCase());
  for (const w of want) {
    const hit = LANGUAGES.find((l) => l.code.toLowerCase() === w) ?? LANGUAGES.find((l) => l.code.split("-")[0] === w.split("-")[0]);
    if (hit) return hit.code;
  }
  return "en";
}

const nameOf = (code: string) => LANGUAGES.find((l) => l.code === code)?.name ?? code;
/** "Deutsch", or "Deutsch (40 %)" while it's partly translated. */
export const languageLabel = (code: string) => {
  const p = PROGRESS[code];
  return code === "en" || p === undefined || p >= 1 ? nameOf(code) : `${nameOf(code)} (${Math.round(p * 100)} %)`;
};
/** The "Match the system" choice, naming what it picks. */
export const autoLabel = () => t("Match the system ({language})", { language: nameOf(systemLanguage()) });

/** The 🌐 menu (the end of the menu bar), the only place to choose: one item per language, the chosen one
 *  ticked (ids "lang.<code>"), each with its flag (drawn by icons.rs `flag_svg`), then Pseudo for translators. "-" is a separator line. */
export function syncLanguageMenu(choice: string) {
  const menu: [string, string, boolean, string][] = [
    ["lang.auto", autoLabel(), choice === "auto" || !choice, systemLanguage()],
    ["-", "", false, ""],
    ...LANGUAGES.map((l): [string, string, boolean, string] => [`lang.${l.code}`, languageLabel(l.code), choice === l.code, l.code]),
    ["-", "", false, ""],
    [`lang.${PSEUDO}`, t("Pseudo (shows untranslated text, for translators)"), choice === PSEUDO, ""],
  ];
  invoke("set_language", { strings: dict, menu }).catch(() => {});
}

const ACCENT: Record<string, string> = { a: "å", e: "é", i: "ï", o: "ö", u: "ü", A: "Å", E: "É", I: "Ï", O: "Ö", U: "Ü", c: "ç", n: "ñ", y: "ý" };
/** "Save {name}" → "⟦Šåvé {name}⟧": placeholders stay as they are. */
export const pseudo = (s: string) => `⟦${s.replace(/\{\w+\}|./g, (m) => (m.length > 1 ? m : ACCENT[m] ?? m))}⟧`;

/** Read the chosen language ("auto" = match the system). Call before the interface loads; `menus` also
 *  translates the native menus and fills the 🌐 menu. */
export async function loadLanguage(pref: string, menus = true) {
  const code = pref === "auto" || !pref ? systemLanguage() : pref;
  lang = "en";
  dict = {};
  try {
    if (code === PSEUDO) {
      const keys = (await files["../locales/_keys.json"]()).default as unknown as string[];
      dict = Object.fromEntries(keys.map((k) => [k, pseudo(plain(k))]));
      lang = PSEUDO;
    } else if (code !== "en" && files[`../locales/${code}.json`]) {
      dict = (await files[`../locales/${code}.json`]()).default;
      lang = code;
    }
  } catch {
    dict = {};
    lang = "en";
  }
  document.documentElement.lang = language();
  const rtl = isRtl();
  document.documentElement.dir = rtl ? "rtl" : "ltr";
  document.documentElement.classList.toggle("rtl", rtl);
  // the native menus translate their own labels from the same text
  if (menus) {
    syncRecentMenu();
    syncLanguageMenu(pref);
  }
}
