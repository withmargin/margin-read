import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { Window } from "happy-dom";
import { ui } from "../src/i18n/ui.ts";

const origin = "https://marginread.com";
const homes = [
  { path: "/", locale: "en", lang: "en" },
  { path: "/zh-hant/", locale: "zh-hant", lang: "zh-Hant" }
];
const legal = [
  { path: "/privacy/", heading: "Privacy Policy", lang: "en" },
  { path: "/terms/", heading: "Terms of Service", lang: "en" }
];
const browser = new Window({
  settings: {
    disableJavaScriptEvaluation: true,
    disableJavaScriptFileLoading: true,
    disableCSSFileLoading: true,
    disableIframePageLoading: true
  }
});

function checkHomepage(doc, { path, locale }) {
  const copy = ui[locale];
  assert.equal(doc.title, copy["html.title"], path);
  assert.equal(
    doc.querySelector('meta[name="description"]')?.content,
    copy["html.description"],
    path
  );
  assert.ok(doc.querySelector("h1")?.textContent.includes(copy["hero.t1"]), path);
  assert.deepEqual(
    [...doc.querySelectorAll("main section")].map((section) => section.id),
    [
      "top",
      "demo",
      "features",
      "providers",
      "privacy",
      "styles",
      "xopt",
      "tech",
      "honest",
      "pricing",
      "faq"
    ],
    path
  );
  for (const peer of homes) {
    const link = doc.querySelector(`.lang-switch a[hreflang="${peer.lang}"]`);
    assert.equal(link?.getAttribute("href"), peer.path, path);
    assert.equal(link.getAttribute("aria-current"), String(peer.path === path), path);
    const alternate = doc.querySelector(`link[rel="alternate"][hreflang="${peer.lang}"]`);
    assert.equal(alternate?.getAttribute("href"), origin + peer.path, path);
  }
}

try {
  const pages = new Map();
  for (const route of [...homes, ...legal]) {
    const { path, lang } = route;
    const html = readFileSync(`dist${path}index.html`, "utf8");
    const doc = new browser.DOMParser().parseFromString(html, "text/html");
    pages.set(path, doc);
    assert.equal(doc.documentElement.lang, lang, path);
    assert.equal(
      doc.querySelector('link[rel="canonical"]')?.getAttribute("href"),
      origin + path,
      path
    );
    if ("locale" in route) checkHomepage(doc, route);
    else assert.equal(doc.querySelector("h1")?.textContent.trim(), route.heading, path);
    for (const { path: legalPath } of legal) {
      assert.ok(
        doc.querySelector(
          `footer a[href="${legalPath}"], footer a[href="${legalPath.slice(0, -1)}"]`
        ),
        `${path} missing footer link to ${legalPath}`
      );
    }
  }
  for (const [path, doc] of pages) {
    for (const link of doc.querySelectorAll("a[href]")) {
      const url = new URL(link.getAttribute("href"), origin + path);
      if (url.origin !== origin) continue;
      const target = pages.get(url.pathname.replace(/\/?$/, "/"));
      const message = `Broken link on ${path} to ${url.href}`;
      assert.ok(target, message);
      if (url.hash)
        assert.ok(target.getElementById(decodeURIComponent(url.hash.slice(1))), message);
    }
  }
  console.log(`Verified ${[...pages.keys()].join(", ")} and internal links`);
} finally {
  browser.close();
}
