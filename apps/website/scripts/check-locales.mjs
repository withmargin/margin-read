import { locales, ui } from "../src/i18n/ui.ts";

// Compare the dictionaries directly. useTranslations would hide missing entries.
const keys = new Set(locales.flatMap((locale) => Object.keys(ui[locale] ?? {})));
const missing = [];
for (const locale of locales) {
  for (const key of keys) {
    if (typeof ui[locale]?.[key] !== "string") missing.push(`${locale} is missing ${key}`);
  }
}
if (missing.length) throw new Error(missing.join("\n"));
console.log(`Checked ${keys.size} translation keys in ${locales.join(", ")}`);
