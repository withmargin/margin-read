import { toContentSettings } from "../background/contentSettings";
import { makeElementVisible, seedDocument, stubComputedStyle } from "../../test/dom";
import { createDeferred } from "../../test/deferred";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SETTINGS } from "../shared/defaults";
import type { LocalTranslationProviderId } from "../shared/localProviders";
import type {
  ExtensionSettings,
  RuntimeMessage,
  TextSegment,
  TranslationResult
} from "../shared/types";
import { createOrchestrator, type ContentOrchestrator } from "./orchestrator";
import { TRANSLATION_CLASS, TRANSLATED_ATTR } from "./translationRenderer";

type SendMessageImpl = (message: RuntimeMessage) => Promise<unknown>;

const SAMPLE_PARAGRAPH =
  "Lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna.";

const TRANSLATION_PREFIX = "[T] ";
const VIEWPORT_HEIGHT = 800;
const NEAR_VIEWPORT_TOP = 1200;
const FAR_VIEWPORT_TOP = 5000;
// Slightly longer than orchestrator.ts's 600ms debounce so a spurious
// rescan would have fired by the time we sample.
const DEBOUNCE_QUIESCE_MS = 700;

let sendMessageMock: ReturnType<typeof vi.fn<SendMessageImpl>>;
let onEnabledChange: ReturnType<typeof vi.fn<(enabled: boolean) => void>>;
let activeOrchestrator: ContentOrchestrator | undefined;

interface RouterOverrides {
  settings?: Partial<ExtensionSettings> | null;
  translateBatch?: (segments: TextSegment[]) => unknown;
}

function makeRouter(overrides: RouterOverrides = {}): SendMessageImpl {
  return (message) => {
    if (message.type === "GET_SETTINGS") {
      if (overrides.settings === null) {
        return Promise.resolve({ ok: true });
      }
      const settings =
        overrides.settings && !("version" in overrides.settings)
          ? overrides.settings
          : toContentSettings({ ...DEFAULT_SETTINGS, ...overrides.settings });
      return Promise.resolve({ ok: true, settings });
    }
    if (message.type === "TRANSLATE_BATCH") {
      if (overrides.translateBatch) {
        return Promise.resolve(overrides.translateBatch(message.segments));
      }
      const results: TranslationResult[] = message.segments.map((segment) => ({
        id: segment.id,
        text: `${TRANSLATION_PREFIX}${segment.text}`
      }));
      return Promise.resolve({ ok: true, results });
    }
    return Promise.resolve({ ok: false, error: `Unexpected message type ${message.type}` });
  };
}

function useRouter(overrides: RouterOverrides = {}): void {
  sendMessageMock.mockImplementation(makeRouter(overrides));
}

function createTestOrchestrator(): ContentOrchestrator {
  const orchestrator = createOrchestrator({ onEnabledChange });
  activeOrchestrator = orchestrator;
  return orchestrator;
}

beforeEach(() => {
  document.documentElement.innerHTML = "<head></head><body></body>";
  onEnabledChange = vi.fn<(enabled: boolean) => void>();
  sendMessageMock = vi.fn<SendMessageImpl>(makeRouter());

  vi.stubGlobal("chrome", {
    runtime: { sendMessage: sendMessageMock, getManifest: () => ({ version: "0.3.2" }) }
  });
  vi.stubGlobal("window", {
    getComputedStyle: stubComputedStyle,
    innerHeight: VIEWPORT_HEIGHT,
    setTimeout: (callback: () => void, ms: number) => globalThis.setTimeout(callback, ms),
    clearTimeout: (id: number) => globalThis.clearTimeout(id)
  });
});

afterEach(async () => {
  if (activeOrchestrator && activeOrchestrator.isEnabled()) {
    await activeOrchestrator.setEnabled(false);
  }
  activeOrchestrator = undefined;
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("createOrchestrator — initial state", () => {
  it("starts disabled and exposes empty debug state", () => {
    const orchestrator = createTestOrchestrator();

    expect(orchestrator.isEnabled()).toBe(false);
    const debug = orchestrator.getDebugState();
    expect(debug.enabled).toBe(false);
    expect(debug.detectedBlocks).toBe(0);
    expect(debug.translatedBlocks).toBe(0);
  });
});

describe("createOrchestrator — happy path", () => {
  it("setEnabled(true) fetches settings, detects blocks, translates, and renders", async () => {
    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    await vi.waitFor(() => {
      const calls = sendMessageMock.mock.calls.map(([msg]) => msg.type);
      expect(calls).toContain("GET_SETTINGS");
      expect(calls).toContain("TRANSLATE_BATCH");
      expect(document.querySelector(`.${TRANSLATION_CLASS}`)).not.toBeNull();
    });

    expect(orchestrator.isEnabled()).toBe(true);
    expect(onEnabledChange).toHaveBeenCalledWith(true);

    const translation = document.querySelector(`.${TRANSLATION_CLASS}`);
    expect(translation?.textContent).toBe(`${TRANSLATION_PREFIX}${SAMPLE_PARAGRAPH}`);
  });

  it("tags source paragraphs with the translated attribute after translation", async () => {
    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    await vi.waitFor(() => {
      expect(document.querySelector(`p[${TRANSLATED_ATTR}="done"]`)).not.toBeNull();
    });
  });
});

describe("createOrchestrator — toggle lifecycle", () => {
  it("setEnabled(false) clears translation nodes and the translated attribute", async () => {
    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);
    await vi.waitFor(() => {
      expect(document.querySelector(`.${TRANSLATION_CLASS}`)).not.toBeNull();
    });

    await orchestrator.setEnabled(false);

    expect(orchestrator.isEnabled()).toBe(false);
    expect(document.querySelectorAll(`.${TRANSLATION_CLASS}`)).toHaveLength(0);
    expect(document.querySelectorAll(`[${TRANSLATED_ATTR}]`)).toHaveLength(0);
    expect(onEnabledChange).toHaveBeenLastCalledWith(false);
  });

  it("setEnabled(true) when already enabled re-fires onEnabledChange without re-fetching settings", async () => {
    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);
    await vi.waitFor(() => {
      expect(sendMessageMock.mock.calls.length).toBeGreaterThan(0);
    });
    const callsBefore = sendMessageMock.mock.calls.length;

    onEnabledChange.mockClear();
    await orchestrator.setEnabled(true);

    expect(onEnabledChange).toHaveBeenCalledWith(true);
    expect(sendMessageMock.mock.calls.length).toBe(callsBefore);
  });
});

describe("createOrchestrator — empty page", () => {
  it("records a debug error when no readable blocks are detected", async () => {
    seedDocument(`<main></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    const debug = orchestrator.getDebugState();
    expect(debug.detectedBlocks).toBe(0);
    expect(debug.lastError).toMatch(/No readable text blocks/);
  });
});

describe("createOrchestrator — error paths", () => {
  it("records the failure when GET_SETTINGS rejects", async () => {
    sendMessageMock.mockImplementationOnce(() => Promise.reject(new Error("network down")));

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    expect(orchestrator.getDebugState().lastError).toMatch(/network down/);
    expect(orchestrator.isEnabled()).toBe(false);
  });

  it("inserts error states when TRANSLATE_BATCH responds with ok: false", async () => {
    useRouter({ translateBatch: () => ({ ok: false, error: "Provider quota exceeded" }) });

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    await vi.waitFor(() => {
      expect(document.querySelector(`p[${TRANSLATED_ATTR}="error"]`)).not.toBeNull();
    });

    expect(orchestrator.getDebugState().lastError).toBe("Provider quota exceeded");
  });

  it("inserts error states when TRANSLATE_BATCH itself rejects (network failure)", async () => {
    sendMessageMock.mockImplementation((message) => {
      if (message.type === "GET_SETTINGS") {
        return Promise.resolve({ ok: true, settings: DEFAULT_SETTINGS });
      }
      if (message.type === "TRANSLATE_BATCH") {
        return Promise.reject(new Error("connection refused"));
      }
      return Promise.resolve({ ok: false });
    });

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    await vi.waitFor(() => {
      expect(orchestrator.getDebugState().lastError).toBe("connection refused");
    });
  });

  it("flags blocks the provider did not return translations for", async () => {
    const paragraphs = Array.from(
      { length: 3 },
      (_, i) => `${SAMPLE_PARAGRAPH} (paragraph ${i + 1})`
    );
    seedDocument(`<main>${paragraphs.map((text) => `<p>${text}</p>`).join("")}</main>`);

    useRouter({
      translateBatch: (segments) => ({
        ok: true,
        results: segments.slice(0, 1).map((segment) => ({
          id: segment.id,
          text: `${TRANSLATION_PREFIX}${segment.text}`
        }))
      })
    });

    const orchestrator = createTestOrchestrator();
    await orchestrator.setEnabled(true);

    await vi.waitFor(() => {
      expect(document.querySelectorAll(`p[${TRANSLATED_ATTR}="done"]`)).toHaveLength(1);
      expect(document.querySelectorAll(`p[${TRANSLATED_ATTR}="error"]`)).toHaveLength(2);
    });
  });
});

describe("createOrchestrator — provider-specific queue", () => {
  it.each<LocalTranslationProviderId>(["openai-compatible", "anthropic-compatible"])(
    "uses smaller batch/concurrency for %s runtimes",
    async (provider) => {
      useRouter({ settings: { ...DEFAULT_SETTINGS, provider } });

      const paragraphs = Array.from({ length: 5 }, (_, i) => `${SAMPLE_PARAGRAPH} extra ${i}`);
      seedDocument(`<main>${paragraphs.map((text) => `<p>${text}</p>`).join("")}</main>`);
      const orchestrator = createTestOrchestrator();

      await orchestrator.setEnabled(true);
      await vi.waitFor(() => {
        expect(document.querySelectorAll(`p[${TRANSLATED_ATTR}="done"]`).length).toBe(
          paragraphs.length
        );
      });

      const batches = sendMessageMock.mock.calls
        .map(([msg]) => msg)
        .filter(
          (msg): msg is Extract<RuntimeMessage, { type: "TRANSLATE_BATCH" }> =>
            msg.type === "TRANSLATE_BATCH"
        )
        .map((msg) => msg.segments.length);
      expect(batches.length).toBeGreaterThanOrEqual(2);
      expect(Math.max(...batches)).toBeLessThanOrEqual(3);
    }
  );
});

describe("createOrchestrator — DOM observers", () => {
  it("rescans when DOM mutations add new translatable content", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);
    await vi.waitFor(() => {
      expect(document.querySelectorAll(`p[${TRANSLATED_ATTR}="done"]`).length).toBe(1);
    });

    const newP = document.createElement("p");
    newP.textContent = `${SAMPLE_PARAGRAPH} added dynamically.`;
    makeElementVisible(newP);
    document.querySelector("main")?.append(newP);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    expect(document.querySelectorAll(`p[${TRANSLATED_ATTR}="done"]`).length).toBe(2);
  });

  it("ignores mutations caused by Margin's own translation node inserts", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);
    await vi.waitFor(() => {
      expect(document.querySelectorAll(`.${TRANSLATION_CLASS}`).length).toBe(1);
    });

    const isTranslateBatch = ([msg]: [RuntimeMessage]): boolean => msg.type === "TRANSLATE_BATCH";
    const batchCallsBefore = sendMessageMock.mock.calls.filter(isTranslateBatch).length;

    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);

    const batchCallsAfter = sendMessageMock.mock.calls.filter(isTranslateBatch).length;
    expect(batchCallsAfter).toBe(batchCallsBefore);
  });
});

describe("createOrchestrator — X longform articles", () => {
  // Mirrors x.com's longform DraftEditor: paragraphs are `data-block` divs, and an @mention
  // paragraph carries inline link-wrapper <div>s between text spans. Once the X adapter has
  // translated every block, a later rescan finds no fresh adapter blocks. The orchestrator must
  // not then fall back to the universal extractor, which would re-split these paragraphs (at the
  // inline link wrappers, and whole for link-free ones) and translate them a second time.
  const X_ARTICLE_HTML = `
    <article data-testid="tweet" role="article">
      <div data-testid="twitterArticleReadView">
        <div data-testid="twitterArticleRichTextView">
          <div data-testid="longformRichTextComponent">
            <div class="longform-unstyled" data-block="true">
              <div><span data-text="true">Mythos got shut down this week and a lot of founders took notice.</span></div>
            </div>
            <div class="longform-unstyled" data-block="true">
              <div><span data-text="true">By now we have a pretty good answer. We have worked with companies like </span><div class="link-wrapper"><a href="/RampLabs">@RampLabs</a></div><span data-text="true"> on the same basic playbook that keeps surprising everyone.</span></div>
            </div>
          </div>
        </div>
      </div>
    </article>
  `;

  it("does not double-translate article paragraphs on a rescan after everything is translated", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    seedDocument(X_ARTICLE_HTML);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);
    await vi.waitFor(() => {
      expect(document.querySelectorAll(`[${TRANSLATED_ATTR}="done"]`).length).toBe(2);
    });

    const translationsAfterFirstPass = document.querySelectorAll(`.${TRANSLATION_CLASS}`).length;
    expect(translationsAfterFirstPass).toBe(2);

    // A benign DOM mutation (not Margin-managed) triggers the orchestrator's rescan.
    const decoy = document.createElement("span");
    decoy.textContent = "x";
    makeElementVisible(decoy);
    document.querySelector('[data-testid="longformRichTextComponent"]')?.append(decoy);

    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);

    expect(document.querySelectorAll(`.${TRANSLATION_CLASS}`).length).toBe(
      translationsAfterFirstPass
    );
  });
});

describe("createOrchestrator — settings fallbacks", () => {
  it("falls back to defaults when settings response omits fields", async () => {
    useRouter({ settings: {} });

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    await vi.waitFor(() => {
      expect(document.querySelectorAll(`p[${TRANSLATED_ATTR}="done"]`)).toHaveLength(1);
    });
  });

  it("falls back to defaults when settings response has no settings property at all", async () => {
    useRouter({ settings: null });

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    await vi.waitFor(() => {
      expect(document.querySelectorAll(`p[${TRANSLATED_ATTR}="done"]`)).toHaveLength(1);
    });
  });
});

describe("createOrchestrator — viewport prioritisation", () => {
  function setRect(element: HTMLElement, rect: Partial<DOMRect>): void {
    Object.defineProperty(element, "getBoundingClientRect", {
      configurable: true,
      value: () => ({
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        toJSON: () => ({}),
        ...rect
      })
    });
  }

  it("translates blocks across all three viewport priority bands", async () => {
    seedDocument(
      `<main>
        <p id="inview">${SAMPLE_PARAGRAPH}</p>
        <p id="near">${SAMPLE_PARAGRAPH}</p>
        <p id="far">${SAMPLE_PARAGRAPH}</p>
      </main>`
    );

    setRect(document.getElementById("inview") as HTMLElement, { top: 100, bottom: 200 });
    setRect(document.getElementById("near") as HTMLElement, {
      top: NEAR_VIEWPORT_TOP,
      bottom: NEAR_VIEWPORT_TOP + 100
    });
    setRect(document.getElementById("far") as HTMLElement, {
      top: FAR_VIEWPORT_TOP,
      bottom: FAR_VIEWPORT_TOP + 100
    });

    const orchestrator = createTestOrchestrator();
    await orchestrator.setEnabled(true);

    await vi.waitFor(() => {
      expect(document.querySelectorAll(`p[${TRANSLATED_ATTR}="done"]`).length).toBe(3);
    });
  });
});

describe("createOrchestrator — debug state plumbing", () => {
  it("reflects detected and translated counts after a scan in debug mode", async () => {
    useRouter({ settings: { ...DEFAULT_SETTINGS, debugMode: true } });

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p><p>${SAMPLE_PARAGRAPH} extra</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);
    await vi.waitFor(() => {
      expect(document.querySelectorAll(`[${TRANSLATED_ATTR}="done"]`).length).toBeGreaterThan(0);
    });

    const debug = orchestrator.getDebugState();
    expect(debug.debugMode).toBe(true);
    expect(debug.detectedBlocks).toBeGreaterThan(0);
    expect(debug.translatedBlocks).toBeGreaterThan(0);
    expect(debug.lastScanAt).toBeGreaterThan(0);
  });

  it("records provider request timing after a translated batch completes", async () => {
    useRouter({ settings: { ...DEFAULT_SETTINGS, debugMode: true } });

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);
    await vi.waitFor(() => {
      expect(document.querySelectorAll(`[${TRANSLATED_ATTR}="done"]`)).toHaveLength(1);
    });

    const debug = orchestrator.getDebugState();
    expect(debug.lastProviderRequestStartedAt).toBeGreaterThan(0);
    expect(debug.lastProviderRequestFinishedAt).toBeGreaterThanOrEqual(
      debug.lastProviderRequestStartedAt ?? 0
    );
    expect(debug.lastProviderDurationMs).toBe(
      (debug.lastProviderRequestFinishedAt ?? 0) - (debug.lastProviderRequestStartedAt ?? 0)
    );
  });

  it("exposes sanitized provider settings for Gemini debug sessions", async () => {
    useRouter({
      settings: {
        ...DEFAULT_SETTINGS,
        debugMode: true,
        provider: "google",
        model: "gemini-1.5-flash",
        providerEndpoint:
          "https://user:pass@generativelanguage.googleapis.com/v1beta/models?key=secret#fragment"
      }
    });

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    expect(orchestrator.getDebugState().providerConfig).toEqual({
      provider: "google",
      providerName: "Google Gemini",
      model: "gemini-1.5-flash",
      endpoint: "https://generativelanguage.googleapis.com/v1beta/models",
      structuredOutput: "responseJsonSchema",
      extensionVersion: "0.3.2"
    });
  });

  it("labels Anthropic-compatible debug sessions as tool schema requests", async () => {
    useRouter({
      settings: {
        ...DEFAULT_SETTINGS,
        debugMode: true,
        provider: "anthropic-compatible",
        model: "local-claude",
        providerEndpoint: "http://user:pass@localhost:8000/v1/messages?token=secret#fragment"
      }
    });

    seedDocument(`<main><p>${SAMPLE_PARAGRAPH}</p></main>`);
    const orchestrator = createTestOrchestrator();

    await orchestrator.setEnabled(true);

    expect(orchestrator.getDebugState().providerConfig).toEqual({
      provider: "anthropic-compatible",
      providerName: "Anthropic Compatible",
      model: "local-claude",
      endpoint: "http://localhost:8000/v1/messages",
      structuredOutput: "tool input_schema",
      extensionVersion: "0.3.2"
    });
  });
});

describe("adjacent reading context", () => {
  function getSegment(before: string, after: string) {
    seedDocument("<main>" + before + "<p>" + SAMPLE_PARAGRAPH + "</p>" + after + "</main>");
    const orchestrator = createTestOrchestrator();
    return orchestrator.setEnabled(true).then(() => {
      const message = sendMessageMock.mock.calls.find(
        ([msg]) => msg.type === "TRANSLATE_BATCH"
      )?.[0];
      if (message?.type !== "TRANSLATE_BATCH") throw new Error("Expected a translation request");
      return message.segments.find((segment) => segment.text === SAMPLE_PARAGRAPH)!;
    });
  }

  it.each([
    "nav",
    "form",
    "pre",
    "code",
    "button",
    "span hidden",
    'span aria-hidden="true"',
    'div class="margin-translation"',
    "div data-margin-floating-controls"
  ])("excludes %s on either side", async (tag) => {
    const neighbor = "<" + tag + ">excluded</" + tag.split(" ")[0] + ">";
    const segment = await getSegment(neighbor, neighbor);
    expect(segment.contextBefore).toBeUndefined();
    expect(segment.contextAfter).toBeUndefined();
  });
  it("keeps readable text while excluding nested controls and hidden text", async () => {
    const segment = await getSegment(
      "<div>Read <em>this</em><button>skip</button></div>",
      "<div><span hidden>hidden</span>Next <code>ignore</code> part</div>"
    );
    expect(segment.contextBefore).toBe("Read this");
    expect(segment.contextAfter).toBe("Next part");
  });
  it("looks past generated translations on each side", async () => {
    const generated = '<div class="margin-translation">private generated text</div>';
    const segment = await getSegment("<p>Previous</p>" + generated, generated + "<p>Next</p>");
    expect(segment.contextBefore).toBe("Previous");
    expect(segment.contextAfter).toBe("Next");
  });

  it("stops at an excluded original neighbor", async () => {
    const segment = await getSegment(
      '<p>Too far</p><nav>Hidden</nav><div class="margin-translation">UI</div>',
      ""
    );
    expect(segment.contextBefore).toBeUndefined();
  });

  it("keeps editable text out of primary segments as well as context", async () => {
    const draft = "This private draft is long enough to be selected as a paragraph.";
    await getSegment(
      "<div contenteditable><p>" + draft + "</p></div>",
      '<p>Another paragraph with a nested <span role="textbox">' + draft + "</span></p>"
    );
    const segments = sendMessageMock.mock.calls.flatMap(([message]) =>
      message.type === "TRANSLATE_BATCH" ? message.segments : []
    );
    expect(segments.map((segment) => segment.text)).toEqual([SAMPLE_PARAGRAPH]);
    expect(JSON.stringify(segments)).not.toContain(draft);
  });

  it("retains the following context on retry", async () => {
    const requests: TextSegment[] = [];
    useRouter({
      translateBatch: ([segment]) => {
        requests.push(segment);
        return { ok: false, error: "Try again" };
      }
    });
    await getSegment("", "<div>Next</div>");
    await vi.waitFor(() => expect(document.querySelector(".margin-retry")).not.toBeNull());
    document.querySelector<HTMLButtonElement>(".margin-retry")!.click();
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests.map((s) => s.contextAfter)).toEqual(["Next", "Next"]);
  });

  it("keeps inline words and punctuation intact and separates blocks", async () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = stubComputedStyle();
      if (element.matches("em,span,br")) style.display = "inline";
      return style;
    });
    const segment = await getSegment(
      "<div>inter<em>national</em> travel<br>today</div>",
      "<div>中<span>文</span>。<div>Next</div>line</div>"
    );
    expect(segment.contextBefore).toBe("international travel today");
    expect(segment.contextAfter).toBe("中文。 Next line");
  });

  it.each([
    "contenteditable",
    'contenteditable="plaintext-only"',
    'role="form"',
    'role="textbox"',
    'role="searchbox"'
  ])("excludes %s on neighbors and nested controls", async (attr) => {
    const draft = "<div " + attr + "><span>private draft</span></div>";
    const segment = await getSegment(draft, "<div>Read " + draft + "this</div>");
    expect(segment.contextBefore).toBeUndefined();
    expect(segment.contextAfter).toBe("Read this");
  });

  it("includes visible display: contents but skips hidden descendants", async () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = stubComputedStyle();
      if (element.matches(".contents")) {
        style.display = "contents";
        Object.defineProperty(element, "offsetParent", { configurable: true, value: null });
      }
      return style;
    });
    const wrapper = '<div class="contents">Read <span hidden>secret</span>this</div>';
    const segment = await getSegment(wrapper, "<div>" + wrapper + "</div>");
    expect(segment.contextBefore).toBe("Read this");
    expect(segment.contextAfter).toBe("Read this");
  });

  it("keeps a read-only neighbor but rejects content hidden by a wrapper", async () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = stubComputedStyle();
      if (element.matches(".transparent")) style.opacity = "0";
      if (element.matches(".contents")) style.display = "contents";
      return style;
    });
    const segment = await getSegment(
      '<div contenteditable="false">Read this</div>',
      '<div class="transparent"><div class="contents">Hidden</div></div>'
    );
    expect(segment.contextBefore).toBe("Read this");
    expect(segment.contextAfter).toBeUndefined();
  });

  it("excludes content-visibility: hidden from blocks and both sides of context", async () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = stubComputedStyle();
      if (element.classList.contains("locked")) style.contentVisibility = "hidden";
      if (element.classList.contains("lazy")) style.contentVisibility = "auto";
      return style;
    });
    const segment = await getSegment(
      '<div class="locked">private neighbor<p>private paragraph long enough for translation.</p></div>',
      '<div class="lazy">Read <div class="locked">private draft</div>this</div>'
    );
    expect(segment.contextBefore).toBeUndefined();
    expect(segment.contextAfter).toBe("Read this");
    expect(JSON.stringify(sendMessageMock.mock.calls)).not.toContain("private");
  });

  it("reads through boxless content-visibility wrappers but skips boxed hidden descendants", async () => {
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = stubComputedStyle();
      if (element.classList.contains("flat")) {
        style.display = "contents";
        Object.defineProperty(element, "offsetParent", { configurable: true, value: null });
      }
      if (element.classList.contains("locked")) style.contentVisibility = "hidden";
      return style;
    });
    const segment = await getSegment(
      '<div class="flat locked">Read <div class="locked">private draft</div>this</div>',
      `<div class="flat locked"><p>${SAMPLE_PARAGRAPH} visible</p></div>`
    );
    expect(segment.contextBefore).toBe("Read this");
    expect(segment.contextAfter).toBe(SAMPLE_PARAGRAPH + " visible");
    expect(document.querySelector(".flat p")!.hasAttribute(TRANSLATED_ATTR)).toBe(true);
    expect(JSON.stringify(sendMessageMock.mock.calls)).not.toContain("private draft");
  });

  it("reads only the first direct summary in closed details", async () => {
    const segment = await getSegment(
      "<details><summary>More</summary>Hidden draft<summary>Hidden</summary></details>",
      "<div><details><summary>Intro</summary><p>Hidden draft paragraph that is long enough to translate.</p></details></div>"
    );
    expect(segment.contextBefore).toBe("More");
    expect(segment.contextAfter).toBe("Intro");
    expect(JSON.stringify(sendMessageMock.mock.calls)).not.toContain("Hidden draft");
  });

  it("skips closed details without a direct summary", async () => {
    const segment = await getSegment(
      "<details>Only hidden text</details>",
      "<details><div><summary>Nested</summary></div></details>"
    );
    expect(segment.contextBefore).toBeUndefined();
    expect(segment.contextAfter).toBeUndefined();
  });

  it("still reads the body of open details", async () => {
    const segment = await getSegment("<details open><summary>More</summary>Visible</details>", "");
    expect(segment.contextBefore).toBe("More Visible");
  });

  it("bounds each side independently", async () => {
    const segment = await getSegment(
      "<p>" + "A".repeat(300) + "</p>",
      "<p>" + "B".repeat(300) + "</p>"
    );
    expect(segment.contextBefore).toBe("A".repeat(280));
    expect(segment.contextAfter).toBe("B".repeat(280));
  });
});

describe("translation request lifecycle", () => {
  it.each([true, false])("ignores late failures after disabling (restart %s)", async (restart) => {
    seedDocument("<main><p>" + SAMPLE_PARAGRAPH + "</p></main>");
    const deferred = createDeferred<unknown>();
    useRouter({ translateBatch: () => deferred.promise });
    const app = createTestOrchestrator();
    await app.setEnabled(true);
    expect(document.querySelector("p")?.getAttribute(TRANSLATED_ATTR)).toBe("pending");
    await app.setEnabled(false);
    if (restart) {
      useRouter();
      await app.setEnabled(true);
    }
    const before = app.getDebugState();
    deferred.reject(new Error("late transport failure"));
    await vi.waitFor(() => expect(app.getDebugState().runningRequests).toBe(0));
    expect(document.querySelector(".margin-translation")?.textContent).toBe(
      restart ? TRANSLATION_PREFIX + SAMPLE_PARAGRAPH : undefined
    );
    expect(app.getDebugState().lastError).toBeUndefined();
    expect(app.getDebugState().lastProviderRequestFinishedAt).toBe(
      before.lastProviderRequestFinishedAt
    );
  });
  it("allows retry after a current request fails", async () => {
    seedDocument("<main><p>" + SAMPLE_PARAGRAPH + "</p></main>");
    useRouter({ translateBatch: () => Promise.reject(new Error("network")) });
    const app = createTestOrchestrator();
    await app.setEnabled(true);
    await vi.waitFor(() => expect(document.querySelector(".margin-retry")).not.toBeNull());
    useRouter();
    document.querySelector<HTMLButtonElement>(".margin-retry")!.click();
    await vi.waitFor(() =>
      expect(document.querySelector("p")?.getAttribute(TRANSLATED_ATTR)).toBe("done")
    );
  });
});

it("leaves no markers on active, queued or deferred paragraphs across restarts", async () => {
  const article =
    '<main data-original="yes">' + ("<p>" + SAMPLE_PARAGRAPH + "</p>").repeat(90) + "</main>";
  seedDocument(article);
  const delayed = createDeferred<unknown>();
  useRouter({ translateBatch: () => delayed.promise });
  const app = createTestOrchestrator();
  await app.setEnabled(true);
  expect(app.getDebugState().detectedBlocks).toBe(90);
  expect(app.getDebugState().queueSize).toBeGreaterThan(0);
  await app.setEnabled(false);
  delayed.resolve({ ok: true, results: [] });
  expect(
    document.querySelectorAll(
      "[data-margin-block-id],[data-margin-render-strategy],[data-margin-translated],.margin-translation"
    )
  ).toHaveLength(0);
  expect(document.body.innerHTML).toBe(article);
  useRouter();
  await app.setEnabled(true);
  await vi.waitFor(() =>
    expect(document.querySelectorAll('[data-margin-translated="done"]')).toHaveLength(80)
  );
  await app.setEnabled(false);
  expect(document.body.innerHTML).toBe(article);
});

describe("isolated page translation runs", () => {
  it.each(["resolve", "reject"])(
    "ignores a stale settings %s after rapid off/on",
    async (outcome) => {
      seedDocument("<main><p>" + SAMPLE_PARAGRAPH + "</p></main>");
      const old = createDeferred<unknown>();
      sendMessageMock.mockImplementationOnce(() => old.promise);
      const app = createTestOrchestrator();
      const starting = app.setEnabled(true);
      await app.setEnabled(false);
      useRouter({ settings: { debugMode: true, provider: "google" } });
      await app.setEnabled(true);
      const calls = onEnabledChange.mock.calls.length;
      if (outcome === "resolve") old.resolve({ ok: true, settings: { provider: "openai" } });
      else old.reject(new Error("old failure"));
      await starting;
      expect(app.getDebugState().providerConfig?.provider).toBe("google");
      expect(app.getDebugState().lastError).toBeUndefined();
      expect(onEnabledChange.mock.calls).toHaveLength(calls);
    }
  );
  it("cancels pending rescans on stop, including a second stop", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    seedDocument("<main><p>" + SAMPLE_PARAGRAPH + "</p></main>");
    const app = createTestOrchestrator();
    await app.setEnabled(true);
    document.body.append(document.createElement("section"));
    await vi.advanceTimersByTimeAsync(20);
    await app.setEnabled(false);
    await app.setEnabled(false);
    await app.setEnabled(true);
    await vi.advanceTimersByTimeAsync(650);
    expect(app.getDebugState().detectedBlocks).toBe(1);
  });
  it("ignores clicks on an old retry control after restarting", async () => {
    seedDocument("<main><p>" + SAMPLE_PARAGRAPH + "</p></main>");
    useRouter({ translateBatch: () => ({ ok: false, error: "failed" }) });
    const app = createTestOrchestrator();
    await app.setEnabled(true);
    await vi.waitFor(() => expect(document.querySelector(".margin-retry")).not.toBeNull());
    const retry = document.querySelector<HTMLButtonElement>(".margin-retry")!;
    await app.setEnabled(false);
    useRouter();
    await app.setEnabled(true);
    const count = sendMessageMock.mock.calls.length;
    retry.click();
    expect(sendMessageMock.mock.calls).toHaveLength(count);
    expect(document.querySelector("p")?.getAttribute(TRANSLATED_ATTR)).toBe("done");
  });
});

it("can translate through an injected client without Chrome messaging", async () => {
  seedDocument("<p>" + SAMPLE_PARAGRAPH + "</p>");
  const app = createOrchestrator({
    onEnabledChange,
    client: {
      settings: async () => ({ ok: true, settings: { targetLanguage: "French" } }),
      translate: async (segments) => ({
        ok: true,
        results: segments.map(({ id }) => ({ id, text: "Bonjour" }))
      })
    }
  });
  activeOrchestrator = app;
  await app.setEnabled(true);
  await vi.waitFor(() =>
    expect(document.querySelector(".margin-translation")?.textContent).toBe("Bonjour")
  );
  expect(sendMessageMock).not.toHaveBeenCalled();
});

describe("late changes to reading eligibility", () => {
  it("checks queued paragraphs again before sending or marking them", async () => {
    seedDocument(
      "<main>" + ("<section><p>" + SAMPLE_PARAGRAPH + "</p></section>").repeat(8) + "</main>"
    );
    const first = createDeferred<unknown>();
    const batches: TextSegment[][] = [];
    useRouter({
      settings: { ...DEFAULT_SETTINGS, provider: "openai-compatible" },
      translateBatch: (segments) => {
        batches.push(segments);
        return batches.length === 1 ? first.promise : { ok: false, error: "offline" };
      }
    });
    const app = createTestOrchestrator();
    await app.setEnabled(true);
    const pending = [...document.querySelectorAll<HTMLElement>("p:not([data-margin-block-id])")];
    expect(pending).toHaveLength(5);
    pending[0].setAttribute("contenteditable", "true");
    pending[1].parentElement!.setAttribute("role", "form");
    pending[2].innerHTML = '<span role="textbox">private draft</span>';
    pending[3].setAttribute("hidden", "");
    for (const el of [pending[0], pending[1], pending[3]]) el.textContent = "private draft";
    first.resolve({ ok: false, error: "offline" });
    await vi.waitFor(() => expect(pending[4].getAttribute(TRANSLATED_ATTR)).toBe("error"));
    expect(batches.map((batch) => batch.length)).toEqual([3, 1]);
    expect(JSON.stringify(batches)).not.toContain("private draft");
    for (const el of pending.slice(0, 4)) {
      expect(el.hasAttribute("data-margin-block-id")).toBe(false);
      expect(el.hasAttribute(TRANSLATED_ATTR)).toBe(false);
      expect(el.parentElement!.querySelector(".margin-translation")).toBeNull();
    }
  });

  it("rejects documents made editable by designMode", async () => {
    seedDocument("<main><p>" + SAMPLE_PARAGRAPH + "</p></main>");
    const original = Object.getOwnPropertyDescriptor(document, "designMode");
    Object.defineProperty(document, "designMode", { configurable: true, value: "on" });
    try {
      await createTestOrchestrator().setEnabled(true);
      expect(sendMessageMock.mock.calls.some(([msg]) => msg.type === "TRANSLATE_BATCH")).toBe(
        false
      );
    } finally {
      if (original) Object.defineProperty(document, "designMode", original);
      else Reflect.deleteProperty(document, "designMode");
    }
  });

  it("cleans live copies of owned blocks and leaves unrelated attributes intact", async () => {
    seedDocument(
      "<main><p>" +
        SAMPLE_PARAGRAPH +
        '</p><span data-margin-block-id="foreign">Other</span></main>'
    );
    const app = createTestOrchestrator();
    await app.setEnabled(true);
    const source = document.querySelector("p")!;
    await vi.waitFor(() => expect(source.getAttribute(TRANSLATED_ATTR)).toBe("done"));
    const copy = source.cloneNode(true) as HTMLElement;
    makeElementVisible(copy);
    source.replaceWith(copy);
    // Let the observer release the detached original before teardown.
    await vi.waitFor(() => expect(source.hasAttribute("data-margin-block-id")).toBe(false));
    await app.setEnabled(false);
    expect(copy.outerHTML).toBe("<p>" + SAMPLE_PARAGRAPH + "</p>");
    expect(document.querySelector('[data-margin-block-id="foreign"]')).not.toBeNull();
    await app.setEnabled(true);
    await vi.waitFor(() => expect(copy.getAttribute(TRANSLATED_ATTR)).toBe("done"));
  });

  it.each(["class", "style"])(
    "rescans when a %s change reveals transparent content",
    async (attr) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      seedDocument("<section><p>" + SAMPLE_PARAGRAPH + "</p></section>");
      const section = document.querySelector("section")!;
      section.setAttribute(attr, attr === "style" ? "opacity: 0" : "transparent");
      vi.spyOn(window, "getComputedStyle").mockImplementation((el) => {
        const style = stubComputedStyle();
        if (el === section && el.hasAttribute(attr)) style.opacity = "0";
        return style;
      });
      await createTestOrchestrator().setEnabled(true);
      expect(document.querySelector("[data-margin-block-id]")).toBeNull();
      section.removeAttribute(attr);
      await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
      expect(document.querySelector("p")!.getAttribute(TRANSLATED_ATTR)).toBe("done");
    }
  );
});

describe("revealing hidden reading blocks", () => {
  const loadingSection = `<section class="loading"><div class="content"><p>${SAMPLE_PARAGRAPH}</p></div></section>`;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.spyOn(window, "getComputedStyle").mockImplementation((element) => {
      const style = stubComputedStyle();
      if (
        element.classList.contains("content") &&
        (document.documentElement.classList.contains("loading") ||
          element.parentElement?.classList.contains("loading"))
      ) {
        style.opacity = "0";
      }
      if (element.classList.contains("locked")) style.contentVisibility = "hidden";
      if (
        element.tagName === "ARTICLE" &&
        element.previousElementSibling?.classList.contains("loading")
      ) {
        style.display = "none";
      }
      if (element instanceof HTMLElement && element.style.visibility) {
        style.visibility = element.style.visibility;
      }
      return style;
    });
  });

  afterEach(() => {
    document.documentElement.classList.remove("loading", "decorative");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each(["section", "html"])(
    "rescans after the %s ancestor loses its loading class",
    async (selector) => {
      seedDocument('<section><div class="content"><p>' + SAMPLE_PARAGRAPH + "</p></div></section>");
      const ancestor = document.querySelector(selector)!;
      ancestor.classList.add("loading");
      await createTestOrchestrator().setEnabled(true);
      expect(sendMessageMock).toHaveBeenCalledTimes(1);
      const scan = vi.spyOn(document, "querySelectorAll");
      ancestor.classList.remove("loading");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
      expect(document.querySelector("p")!.getAttribute(TRANSLATED_ATTR)).toBe("done");
      expect(sendMessageMock).toHaveBeenCalledTimes(2);
      expect(scan).toHaveBeenCalled();

      scan.mockClear();
      ancestor.classList.add("decorative");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
      expect(scan).not.toHaveBeenCalled();
    }
  );

  it.each(["visibility", "content-visibility"])(
    "requeues a paragraph hidden by %s at dispatch when it becomes visible again",
    async (property) => {
      seedDocument("<main>" + ("<p>" + SAMPLE_PARAGRAPH + "</p>").repeat(4) + "</main>");
      const first = createDeferred<unknown>();
      const batches: TextSegment[][] = [];
      const reply = (segments: TextSegment[]) => ({
        ok: true,
        results: segments.map(({ id }) => ({ id, text: "Translated" }))
      });
      useRouter({
        settings: { ...DEFAULT_SETTINGS, provider: "openai-compatible" },
        translateBatch: (segments) => {
          batches.push(segments);
          return batches.length === 1 ? first.promise : reply(segments);
        }
      });
      const app = createTestOrchestrator();
      await app.setEnabled(true);
      const queued = document.querySelector<HTMLElement>("p:not([data-margin-block-id])")!;
      if (property === "visibility") queued.style.visibility = "hidden";
      else queued.parentElement!.classList.add("locked");
      first.resolve(reply(batches[0]));
      await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
      expect(app.getDebugState().queueSize).toBe(0);
      expect(queued.hasAttribute(TRANSLATED_ATTR)).toBe(false);
      expect(batches).toHaveLength(1);
      if (property === "visibility") queued.style.visibility = "visible";
      else queued.parentElement!.classList.remove("locked");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
      expect(queued.getAttribute(TRANSLATED_ATTR)).toBe("done");
      expect(batches.map((batch) => batch.length)).toEqual([3, 1]);
    }
  );

  it.each([true, false])(
    "rescans when a sibling reveals an article (hidden child %s)",
    async (withChild) => {
      const child = withChild ? `<p class="locked">${SAMPLE_PARAGRAPH}</p>` : "";
      seedDocument(
        `<section class="loading">${child}</section><article><p>${SAMPLE_PARAGRAPH}</p></article>`
      );
      await createTestOrchestrator().setEnabled(true);
      expect(sendMessageMock).toHaveBeenCalledTimes(1);
      document.querySelector("section")!.classList.remove("loading");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
      expect(document.querySelector("article p")!.getAttribute(TRANSLATED_ATTR)).toBe("done");
      expect(document.querySelector("section p")?.hasAttribute(TRANSLATED_ATTR)).toBeFalsy();
    }
  );

  it.each([true, false])(
    "rechecks short paragraphs after an inline reveal (other hidden block %s)",
    async (withOther) => {
      const other = withOther ? `<p class="locked">${SAMPLE_PARAGRAPH}</p>` : "";
      seedDocument(
        `<section class="loading">${other}<p id="short">Hi <span>${SAMPLE_PARAGRAPH}</span></p></section>`
      );
      const section = document.querySelector("section")!;
      const short = document.querySelector<HTMLElement>("#short")!;
      Object.defineProperty(short, "innerText", {
        configurable: true,
        get: () => (section.classList.contains("loading") ? "Hi" : short.textContent)
      });
      await createTestOrchestrator().setEnabled(true);
      expect(sendMessageMock).toHaveBeenCalledTimes(1);
      const scan = vi.spyOn(document, "querySelectorAll");
      section.classList.add("decorative");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
      expect(scan).not.toHaveBeenCalled();
      section.classList.remove("loading");
      await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
      expect(short.getAttribute(TRANSLATED_ATTR)).toBe("done");
      expect(sendMessageMock).toHaveBeenCalledTimes(2);
    }
  );

  it("skips repeated root and wrapper changes until a hidden block is revealed", async () => {
    seedDocument(loadingSection);
    await createTestOrchestrator().setEnabled(true);
    const scan = vi.spyOn(document, "querySelectorAll");
    const section = document.querySelector("section")!;
    document.documentElement.classList.add("decorative");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    document.body.style.setProperty("--scroll", "10px");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    section.classList.add("decorative");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    expect(scan).not.toHaveBeenCalled();
    section.classList.remove("loading");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    expect(document.querySelector("p")!.getAttribute(TRANSLATED_ATTR)).toBe("done");
  });

  it("still scans inserted paragraphs during a pending visibility check", async () => {
    seedDocument(loadingSection);
    await createTestOrchestrator().setEnabled(true);
    document.body.classList.add("decorative");
    await vi.advanceTimersByTimeAsync(100);
    const added = document.createElement("p");
    added.textContent = SAMPLE_PARAGRAPH;
    makeElementVisible(added);
    document.body.append(added);
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    expect(added.getAttribute(TRANSLATED_ATTR)).toBe("done");
    expect(document.querySelector("section p")!.hasAttribute(TRANSLATED_ATTR)).toBe(false);
  });

  it("checks all changed wrappers once at the end of the debounce period", async () => {
    seedDocument(`<main>${loadingSection.repeat(2)}</main>`);
    await createTestOrchestrator().setEnabled(true);
    const [first, second] = document.querySelectorAll("section");
    const style = vi.mocked(window.getComputedStyle);
    style.mockClear();
    first.classList.add("decorative");
    await vi.advanceTimersByTimeAsync(100);
    second.classList.remove("loading");
    await vi.advanceTimersByTimeAsync(100);
    expect(style).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    expect(first.querySelector("p")!.hasAttribute(TRANSLATED_ATTR)).toBe(false);
    expect(second.querySelector("p")!.getAttribute(TRANSLATED_ATTR)).toBe("done");
  });

  it.each(["resolve", "reject"])("ignores settings that %s after a restart", async (outcome) => {
    seedDocument("<main></main>");
    const first = createDeferred<unknown>();
    sendMessageMock.mockImplementationOnce(() => first.promise);
    const app = createTestOrchestrator();
    const stale = app.setEnabled(true);
    await app.setEnabled(false);
    await app.setEnabled(true);
    const active = app.getDebugState();
    onEnabledChange.mockClear();
    if (outcome === "resolve") first.resolve({ ok: true, settings: { debugMode: true } });
    else first.reject(new Error("stale settings"));
    await stale;
    const timers = vi.spyOn(window, "setTimeout");
    const added = document.createElement("p");
    added.textContent = SAMPLE_PARAGRAPH;
    makeElementVisible(added);
    document.body.append(added);
    await vi.advanceTimersByTimeAsync(0);
    expect(timers).toHaveBeenCalledTimes(1);
    expect(app.getDebugState()).toEqual(active);
    expect(onEnabledChange).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    expect(added.getAttribute(TRANSLATED_ATTR)).toBe("done");
  });

  it("discards pending mutations when translation is restarted", async () => {
    seedDocument(loadingSection);
    const app = createTestOrchestrator();
    await app.setEnabled(true);
    document.body.append(document.createElement("div"));
    await vi.advanceTimersByTimeAsync(100);
    await app.setEnabled(false);
    await app.setEnabled(true);
    const scan = vi.spyOn(document, "querySelectorAll");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    expect(scan).not.toHaveBeenCalled();
  });

  it("ignores unrelated class changes without rescanning the page", async () => {
    seedDocument(loadingSection + "<aside></aside>");
    const app = createTestOrchestrator();
    await app.setEnabled(true);
    const scan = vi.spyOn(document, "querySelectorAll");
    document.querySelector("aside")!.classList.add("animated");
    await vi.advanceTimersByTimeAsync(DEBOUNCE_QUIESCE_MS);
    expect(scan).not.toHaveBeenCalled();
  });
});
