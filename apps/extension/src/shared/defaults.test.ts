import { isLocalTranslationProvider } from "./localProviders";
import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, PROVIDER_DEFAULTS, structuredOutput } from "./defaults";

describe("provider defaults", () => {
  it("defines defaults for every supported provider", () => {
    expect(Object.keys(PROVIDER_DEFAULTS).sort()).toEqual([
      "anthropic",
      "anthropic-compatible",
      "google",
      "openai",
      "openai-compatible"
    ]);
  });

  it("uses the OpenAI provider as the initial default", () => {
    expect(DEFAULT_SETTINGS.provider).toBe("openai");
    expect(DEFAULT_SETTINGS.providerEndpoint).toBe(PROVIDER_DEFAULTS.openai.providerEndpoint);
    expect(DEFAULT_SETTINGS.model).toBe(PROVIDER_DEFAULTS.openai.model);
    expect(DEFAULT_SETTINGS.showFloatingButton).toBe(true);
    expect(DEFAULT_SETTINGS.showTranslationLabel).toBe(false);
    expect(DEFAULT_SETTINGS.cacheMode).toBe("session");
  });

  it("keeps provider endpoints editable but initialized to official APIs", () => {
    expect(PROVIDER_DEFAULTS.openai.providerEndpoint).toBe(
      "https://api.openai.com/v1/chat/completions"
    );
    expect(PROVIDER_DEFAULTS.anthropic.providerEndpoint).toBe(
      "https://api.anthropic.com/v1/messages"
    );
    expect(PROVIDER_DEFAULTS.google.providerEndpoint).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models"
    );
    expect(PROVIDER_DEFAULTS["openai-compatible"].providerEndpoint).toBe(
      "http://localhost:1234/v1/chat/completions"
    );
    expect(PROVIDER_DEFAULTS["anthropic-compatible"].providerEndpoint).toBe(
      "http://localhost:8000/v1/messages"
    );
  });
});

it.each([
  ["openai", false, "json_schema"],
  ["anthropic", false, "tool input_schema"],
  ["google", false, "responseJsonSchema"],
  ["openai-compatible", true, "json_object"],
  ["anthropic-compatible", true, "tool input_schema"]
] as const)("describes %s for settings, batching and diagnostics", (id, local, output) => {
  expect(PROVIDER_DEFAULTS[id].displayName).toBeTruthy();
  expect(isLocalTranslationProvider(id)).toBe(local);
  expect(structuredOutput(id, true)).toBe(output);
  expect(structuredOutput(id, false)).toBe(id === "openai-compatible" ? "prompt only" : output);
});
