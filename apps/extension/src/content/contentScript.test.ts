import { afterEach, expect, it, vi } from "vitest";
import { chromeStorage, runtimeMessages } from "../../test/chrome";
import { DEFAULT_SETTINGS, SETTINGS_KEY } from "../shared/defaults";
import { installFloatingButton } from "./floatingButton";

vi.mock("./floatingButton", () => ({ installFloatingButton: vi.fn() }));
const install = vi.mocked(installFloatingButton);
const positionKey = "margin.floatingButton.positionRatio";
async function mount({ fail = false, defer = false } = {}) {
  vi.resetModules();
  const settings = { ...DEFAULT_SETTINGS, model: "kept" };
  const store = new Map<string, unknown>([
    [SETTINGS_KEY, settings],
    [positionKey, 0.3]
  ]);
  const storage = chromeStorage(store);
  const onMessage = runtimeMessages();
  const sendMessage = vi.fn().mockResolvedValue({ ok: true, settings });
  const handle = { syncFromSettings: vi.fn(), dispose: vi.fn(), setEnabledState: vi.fn() };
  install.mockReturnValue(handle);
  if (fail) {
    storage.local.get.mockRejectedValueOnce(new Error("no position"));
    sendMessage.mockRejectedValueOnce(new Error("no settings"));
  }
  vi.stubGlobal("chrome", { storage, runtime: { onMessage, sendMessage } });
  if (defer) document.body.remove();
  await import("./contentScript");
  if (defer) {
    expect(install).not.toHaveBeenCalled();
    document.documentElement.append(document.createElement("body"));
    window.dispatchEvent(new Event("DOMContentLoaded"));
  }
  await vi.waitFor(() => expect(install).toHaveBeenCalledOnce());
  return { sendMessage, onMessage, handle, storage, store, button: install.mock.calls[0][0] };
}

afterEach(() => {
  install.mockReset();
  vi.unstubAllGlobals();
  document.documentElement.innerHTML = "<head></head><body></body>";
});

it("routes page state and async toggles to the actual orchestrator", async () => {
  const { onMessage, handle, button } = await mount();
  const reply = vi.fn();
  onMessage.emit({ type: "CLEAR_CACHE" }, {}, reply);
  expect(reply).not.toHaveBeenCalled();
  onMessage.emit({ type: "GET_PAGE_STATE" }, {}, reply);
  expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: true, enabled: false }));
  for (const enabled of [true, false]) {
    reply.mockClear();
    const result = onMessage.emit(
      enabled ? { type: "TOGGLE_TRANSLATION", enabled: true } : { type: "TOGGLE_TRANSLATION" },
      {},
      reply
    );
    expect(result).toEqual([true]);
    await vi.waitFor(() =>
      expect(reply).toHaveBeenCalledWith(expect.objectContaining({ ok: true, enabled }))
    );
    expect(handle.setEnabledState).toHaveBeenLastCalledWith(enabled);
  }
  await button.onToggle();
  expect(handle.setEnabledState).toHaveBeenLastCalledWith(true);
  await button.onToggle();
});

it("waits for the body, restores placement and persists only the intended changes", async () => {
  const { button, storage, store, handle, sendMessage } = await mount({ defer: true });
  expect(button.initialPositionRatio).toBe(0.3);
  expect(handle.syncFromSettings).toHaveBeenCalledOnce();
  storage.onChanged.emit({ [SETTINGS_KEY]: { newValue: { showFloatingButton: false } } }, "sync");
  button.onPositionChange?.(0.75);
  expect(store.get(positionKey)).toBe(0.75);
  expect(handle.syncFromSettings).toHaveBeenCalledOnce();
  button.onClose?.();
  expect(sendMessage).toHaveBeenLastCalledWith({ type: "DISABLE_FLOATING_BUTTON" });
  expect(storage.local.get).toHaveBeenCalledOnce();
  expect(storage.local.set).toHaveBeenCalledOnce();
  storage.onChanged.emit(
    {
      [SETTINGS_KEY]: {
        newValue: { ...DEFAULT_SETTINGS, apiKey: "example", showFloatingButton: false }
      }
    },
    "local"
  );
  expect(handle.syncFromSettings).toHaveBeenLastCalledWith({
    targetLanguage: "English",
    showFloatingButton: false
  });
});

it("uses default placement and disposes the control when initialization fails", async () => {
  const { button, storage, handle } = await mount({ fail: true });
  expect(button.initialPositionRatio).toBeNull();
  expect(handle.dispose).toHaveBeenCalledOnce();
  storage.onChanged.emit({ [SETTINGS_KEY]: { newValue: DEFAULT_SETTINGS } }, "local");
  expect(handle.syncFromSettings).not.toHaveBeenCalled();
});
