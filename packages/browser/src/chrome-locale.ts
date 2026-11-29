// A locale as stock Chrome makes it its own: the language list (navigator.languages and Accept-Language) and the
// default Intl locale that Google Chrome derives from an OS language, read from Chrome itself.
//
// Chrome ships a fixed set of interface languages (no en-IN, en-AU or es-MX), resolves an OS locale to one of them
// (en-IN → en-GB, es-MX → es-419, zh-HK → zh-TW), and takes its default language list from that interface language's
// resources and its default Intl locale from the interface language. So a stock Chrome on an English (India) machine
// sends "en-GB,en-US;q=0.9,en;q=0.8", where the old rule (the locale, then its base) sent "en-IN,en;q=0.9": a list no
// stock Chrome makes by itself, which a site's edge can read on every request with no script. 29 Nov, from one address
// and one machine: a grocery site's product API refused its first call (403) 5 of 5 times with en-IN,en and allowed
// it 4 of 4 with en-US,en or en-GB,en, interleaved; an hour later the old build and this one were both allowed 4 of 4,
// so such a list tips a score already near refusal rather than refusing alone.
//
// STOCK was measured on Google Chrome 158 (Windows, 29 Nov 2026): a fresh profile started with --lang=<locale> and no
// --accept-lang, navigator.languages and Intl.DateTimeFormat().resolvedOptions().locale read back. Measure it again the
// same way (on Windows or a Mac: Chrome on Linux ignores --lang) after a release that changes them. Each value is
// "languages|intl".
const STOCK: Readonly<Record<string, string>> = {
  "ar": "ar,en-US,en|ar", "ar-EG": "ar,en-US,en|ar", "ar-SA": "ar,en-US,en|ar", "bn-BD": "bn-IN,bn,en-US,en|bn",
  "cs-CZ": "cs-CZ,cs|cs", "da-DK": "da-DK,da,en-US,en|da", "de": "de-DE,de,en-US,en|de",
  "de-AT": "de-DE,de,en-US,en|de", "de-CH": "de-DE,de,en-US,en|de", "de-DE": "de-DE,de,en-US,en|de",
  "el-GR": "el-GR,el|el", "en": "en-US,en|en-US", "en-AE": "en-US,en|en-US", "en-AU": "en-GB,en-US,en|en-GB",
  "en-CA": "en-GB,en-US,en|en-GB", "en-GB": "en-GB,en-US,en|en-GB", "en-IE": "en-GB,en-US,en|en-GB",
  "en-IN": "en-GB,en-US,en|en-GB", "en-KE": "en-GB,en-US,en|en-GB", "en-LK": "en-US,en|en-US",
  "en-MY": "en-GB,en-US,en|en-GB", "en-NG": "en-GB,en-US,en|en-GB", "en-NZ": "en-GB,en-US,en|en-GB",
  "en-PH": "en-US,en|en-US", "en-PK": "en-GB,en-US,en|en-GB", "en-SG": "en-GB,en-US,en|en-GB",
  "en-US": "en-US,en|en-US", "en-ZA": "en-GB,en-US,en|en-GB", "es": "es-ES,es|es", "es-AR": "es-419,es|es-419",
  "es-CL": "es-419,es|es-419", "es-CO": "es-419,es|es-419", "es-ES": "es-ES,es|es", "es-MX": "es-419,es|es-419",
  "es-PE": "es-419,es|es-419", "fi-FI": "fi-FI,fi,en-US,en|fi", "fil-PH": "fil,fil-PH,tl,en-US,en|fil",
  "fr": "fr-FR,fr,en-US,en|fr", "fr-FR": "fr-FR,fr,en-US,en|fr", "he-IL": "he-IL,he,en-US,en|he",
  "hi-IN": "hi-IN,hi,en-US,en|hi", "hu-HU": "hu-HU,hu,en-US,en|hu", "id-ID": "id-ID,id,en-US,en|id",
  "it-IT": "it-IT,it,en-US,en|it", "ja-JP": "ja,en-US,en|ja", "km-KH": "en-US,en|en-US",
  "ko-KR": "ko-KR,ko,en-US,en|ko", "ms-MY": "en-US,en|ms", "nb-NO": "nb-NO,nb,no,nn,en-US,en|nb",
  "nl-BE": "nl-NL,nl,en-US,en|nl", "nl-NL": "nl-NL,nl,en-US,en|nl", "pl-PL": "pl-PL,pl,en-US,en|pl",
  "pt-BR": "pt-BR,pt,en-US,en|pt-BR", "pt-PT": "pt-PT,pt,en-US,en|pt-PT", "ro-RO": "ro-RO,ro,en-US,en|ro",
  "ru-RU": "ru-RU,ru,en-US,en|ru", "si-LK": "en-US,en|en-US", "sv-SE": "sv-SE,sv,en-US,en|sv",
  "sw-KE": "sw,en-GB,en|sw", "th-TH": "th-TH,th|th", "tr-TR": "tr-TR,tr,en-US,en|tr", "uk-UA": "uk-UA,uk,en-US,en|uk",
  "ur-PK": "en-US,en|ur", "vi-VN": "vi-VN,vi,fr-FR,fr,en-US,en|vi", "zh-CN": "zh-CN,zh|zh-CN",
  "zh-HK": "zh-TW,zh,en-US,en|zh-TW", "zh-TW": "zh-TW,zh,en-US,en|zh-TW",
};

/** Canonical case for a BCP 47 tag of language and region ("en-in" → "en-IN"); other shapes are trimmed only. */
function canonical(locale: string): string {
  const m = /^([a-z]{2,3})(?:[-_]([a-z]{2}|\d{3}))?$/i.exec(locale.trim());
  if (!m) return locale.trim();
  return m[2] ? `${m[1]!.toLowerCase()}-${m[2].toUpperCase()}` : m[1]!.toLowerCase();
}

/**
 * Stock Chrome's language identity for an OS locale: `languages`, most-preferred first, and `intl`, the default Intl
 * locale. A measured locale is Chrome's own answer; another follows the patterns measured for its kind (English other
 * than US → en-GB's; Spanish other than Spain → es-419's; Portuguese other than Brazil → pt-PT's; Chinese of Hong Kong,
 * Macao or Taiwan → zh-TW's, else zh-CN's; a language measured bare → its entry; else the locale, its base and US
 * English, Intl the base), an approximation where Chrome was not asked. None given is US English.
 */
export function stockLocale(locale: string | undefined): { languages: string[]; intl: string } {
  const l = canonical(locale ?? "en-US") || "en-US";
  const [base = l, region] = l.split("-");
  const entry =
    STOCK[l] ??
    (base === "en" && region ? STOCK["en-GB"] : undefined) ??
    (base === "es" && region ? STOCK["es-AR"] : undefined) ??
    (base === "pt" && region ? STOCK["pt-PT"] : undefined) ??
    (base === "zh" ? STOCK[region === "HK" || region === "MO" || region === "TW" ? "zh-TW" : "zh-CN"] : undefined) ??
    STOCK[base];
  if (entry) {
    const [langs, intl] = entry.split("|") as [string, string];
    return { languages: langs.split(","), intl };
  }
  return { languages: region ? [l, base, "en-US", "en"] : [l, "en-US", "en"], intl: base };
}

/** Stock Chrome's language list for an OS locale (see stockLocale), most-preferred first. */
export function stockLanguages(locale: string | undefined): string[] {
  return stockLocale(locale).languages;
}

/** Stock Chrome's default Intl locale for an OS locale (see stockLocale): its interface language, "en-IN" → "en-GB". */
export function stockIntlLocale(locale: string | undefined): string {
  return stockLocale(locale).intl;
}
