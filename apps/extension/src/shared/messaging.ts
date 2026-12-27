import type { PageMessage, Reply, RuntimeMessage, WorkerMessage } from "./types";

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function validSuccess(type: RuntimeMessage["type"], value: Record<string, unknown>): boolean {
  switch (type) {
    case "DISABLE_FLOATING_BUTTON":
    case "CLEAR_CACHE":
      return true;
    case "GET_SETTINGS":
      return value.settings === undefined || record(value.settings);
    case "LIST_MODELS":
      return (
        Array.isArray(value.models) &&
        value.models.every((model: unknown) => record(model) && typeof model.id === "string")
      );
    case "TRANSLATE_BATCH":
      return (
        Array.isArray(value.results) &&
        value.results.every(
          (item: unknown) =>
            record(item) && typeof item.id === "string" && typeof item.text === "string"
        )
      );
    case "GET_PAGE_STATE":
    case "TOGGLE_TRANSLATION":
      return (
        typeof value.enabled === "boolean" && (value.debug === undefined || record(value.debug))
      );
  }
}

function decode<K extends RuntimeMessage["type"]>(type: K, value: unknown): Reply<K> {
  if (record(value)) {
    if (value.ok === false && typeof value.error === "string")
      return { ok: false, error: value.error };
    if (value.ok === true && validSuccess(type, value)) return value as Reply<K>;
  }
  return { ok: false, error: `Invalid response to ${type}.` };
}

// Keep transport rejections distinct so each UI can provide the appropriate fallback.
export async function sendWorker<M extends WorkerMessage>(message: M): Promise<Reply<M["type"]>> {
  return decode(message.type, await chrome.runtime.sendMessage(message));
}

export async function sendPage(
  tabId: number,
  message: PageMessage
): Promise<Reply<PageMessage["type"]>> {
  return decode(message.type, await chrome.tabs.sendMessage(tabId, message));
}
