import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { initializeLanguageSelect } from "./languageSelect";
import { LANGUAGE_OPTIONS } from "./languages";

describe("language select", () => {
  let input: HTMLInputElement;
  let hiddenInput: HTMLInputElement;
  let listbox: HTMLElement;

  beforeEach(() => {
    vi.stubGlobal("document", document.implementation.createHTMLDocument("languages"));
    document.body.innerHTML = `
      <span class="language-combobox">
        <input id="target-language-combobox" />
        <input name="targetLanguage" type="hidden" />
        <span id="target-language-listbox" hidden></span>
      </span>
    `;
    input = document.querySelector<HTMLInputElement>("#target-language-combobox")!;
    hiddenInput = document.querySelector<HTMLInputElement>("[name='targetLanguage']")!;
    listbox = document.querySelector<HTMLElement>("#target-language-listbox")!;
  });

  it("shows the full option list when opening a selected language", () => {
    initializeLanguageSelect({ input, hiddenInput, listbox }, "Traditional Chinese");

    input.dispatchEvent(new FocusEvent("focus"));

    expect(listbox.hidden).toBe(false);
    expect(listbox.children).toHaveLength(8);
    expect(listbox.children[0]?.textContent).toContain(LANGUAGE_OPTIONS[0]?.name);
  });

  it("filters options only after the user types", () => {
    initializeLanguageSelect({ input, hiddenInput, listbox }, "Traditional Chinese");

    input.value = "jap";
    input.dispatchEvent(new InputEvent("input"));

    const optionText = Array.from(listbox.children, (element) => element.textContent ?? "");
    expect(optionText).toEqual(expect.arrayContaining([expect.stringContaining("Japanese")]));
    expect(optionText).not.toEqual(
      expect.arrayContaining([expect.stringContaining("Traditional Chinese")])
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  function press(key: string) {
    const event = new KeyboardEvent("keydown", { key, cancelable: true });
    input.dispatchEvent(event);
    return event;
  }

  it.each(["source", "target"])("keeps the %s selection and ARIA state in sync", (prefix) => {
    initializeLanguageSelect({ input, hiddenInput, listbox, optionIdPrefix: prefix }, "English");
    const changed = vi.fn();
    hiddenInput.addEventListener("change", changed);
    press("ArrowDown");
    expect(input.getAttribute("aria-expanded")).toBe("true");
    press("ArrowUp");
    expect(input.getAttribute("aria-activedescendant")).toBe(prefix + "-option-0");
    for (let i = 0; i < 10; i++) press("ArrowDown");
    expect(input.getAttribute("aria-activedescendant")).toBe(prefix + "-option-7");
    expect(listbox.children[7].getAttribute("aria-selected")).toBe("true");
    press("Enter");
    expect(hiddenInput.value).toBe(LANGUAGE_OPTIONS[7].promptName);
    expect(changed).toHaveBeenCalledOnce();
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    press("ArrowUp");
    expect(listbox.hidden).toBe(false);
    expect(input.getAttribute("aria-activedescendant")).toBe(prefix + "-option-7");
    press("Escape");
    expect(listbox.hidden).toBe(true);
    expect(press("Enter").defaultPrevented).toBe(false);
  });

  it("does not submit stale values for an empty result", () => {
    initializeLanguageSelect({ input, hiddenInput, listbox }, "English");
    input.value = "no matches";
    input.dispatchEvent(new InputEvent("input"));
    press("ArrowDown");
    press("ArrowUp");
    expect(listbox.children).toHaveLength(0);
    expect(press("Enter").defaultPrevented).toBe(true);
    expect(hiddenInput.value).toBe("English");
    expect(input.getAttribute("aria-activedescendant")).toBeFalsy();
  });

  it("supports pointer selection, outside clicks and restoring a custom value", () => {
    const controller = initializeLanguageSelect({ input, hiddenInput, listbox }, "Custom language");
    const changed = vi.fn();
    hiddenInput.addEventListener("change", changed);
    expect(input.value).toBe("Custom language");
    input.dispatchEvent(new FocusEvent("focus"));
    input.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(listbox.hidden).toBe(false);
    listbox.children[1].dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(input.value).toContain("繁體中文");
    expect(hiddenInput.value).toBe("Traditional Chinese");
    controller.setValue("Traditional Chinese");
    expect(changed).toHaveBeenCalledOnce();
    press("ArrowDown");
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    expect(listbox.hidden).toBe(true);
    controller.setValue("Custom language");
    expect(hiddenInput.value).toBe("Custom language");
  });
});
