import { describe, expect, it } from "vitest";
import { stockIntlLocale, stockLanguages, stockLocale } from "./chrome-locale.js";

describe("stock Chrome's language identity for a locale", () => {
  it("is Chrome's own list and Intl locale where measured (its interface language first)", () => {
    expect(stockLocale("en-IN")).toEqual({ languages: ["en-GB", "en-US", "en"], intl: "en-GB" });
    expect(stockLocale("en-US")).toEqual({ languages: ["en-US", "en"], intl: "en-US" });
    expect(stockLocale("de-AT")).toEqual({ languages: ["de-DE", "de", "en-US", "en"], intl: "de" });
    expect(stockLocale("es-MX")).toEqual({ languages: ["es-419", "es"], intl: "es-419" });
    expect(stockLocale("ja-JP")).toEqual({ languages: ["ja", "en-US", "en"], intl: "ja" });
    expect(stockLocale("zh-HK")).toEqual({ languages: ["zh-TW", "zh", "en-US", "en"], intl: "zh-TW" });
    expect(stockLocale("vi-VN")).toEqual({ languages: ["vi-VN", "vi", "fr-FR", "fr", "en-US", "en"], intl: "vi" });
  });
  it("never answers the old locale-and-base pair for a locale Chrome has no interface language of", () => {
    for (const l of ["en-IN", "en-AU", "en-SG", "en-ZA", "es-AR", "de-CH", "nl-BE"]) expect(stockLanguages(l).join(",")).not.toBe(`${l},${l.split("-")[0]}`);
  });
  it("follows the measured patterns for a locale it was not measured on", () => {
    expect(stockLanguages("en-JM")).toEqual(["en-GB", "en-US", "en"]);
    expect(stockLanguages("es-UY")).toEqual(["es-419", "es"]);
    expect(stockLanguages("es-419")).toEqual(["es-419", "es"]);
    expect(stockLanguages("pt-AO")).toEqual(["pt-PT", "pt", "en-US", "en"]);
    expect(stockLanguages("zh-SG")).toEqual(["zh-CN", "zh"]);
    expect(stockLanguages("zh-MO")).toEqual(["zh-TW", "zh", "en-US", "en"]);
    expect(stockLanguages("fr-CA")).toEqual(["fr-FR", "fr", "en-US", "en"]);
    expect(stockLocale("sk-SK")).toEqual({ languages: ["sk-SK", "sk", "en-US", "en"], intl: "sk" });
    expect(stockLocale("sk")).toEqual({ languages: ["sk", "en-US", "en"], intl: "sk" });
  });
  it("reads any case and an underscore, and US English when none is given", () => {
    expect(stockLanguages("en_in")).toEqual(["en-GB", "en-US", "en"]);
    expect(stockLanguages(undefined)).toEqual(["en-US", "en"]);
    expect(stockIntlLocale(undefined)).toBe("en-US");
    expect(stockIntlLocale("EN-IN")).toBe("en-GB");
  });
});
