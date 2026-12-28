import { vi } from "vitest";
import type { RuntimeMessage } from "../src/shared/types";

export function chromeEvent<Args extends unknown[], Result = void>() {
  type Listener = (...args: Args) => Result;
  const listeners = new Set<Listener>();
  return {
    addListener: vi.fn((listener: Listener) => {
      listeners.add(listener);
    }),
    removeListener: vi.fn((listener: Listener) => {
      listeners.delete(listener);
    }),
    emit: (...args: Args) => Array.from(listeners, (listener) => listener(...args))
  };
}

export function runtimeMessages() {
  return chromeEvent<[RuntimeMessage, unknown, (response: unknown) => void], boolean | undefined>();
}

export function chromeStorage(store = new Map<string, unknown>()) {
  const onChanged = chromeEvent<[Record<string, chrome.storage.StorageChange>, string]>();
  const local = {
    get: vi.fn((key: string | null) =>
      Promise.resolve(key === null ? Object.fromEntries(store) : { [key]: store.get(key) })
    ),
    set: vi.fn(async (values: Record<string, unknown>) => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const [key, newValue] of Object.entries(values)) {
        changes[key] = { oldValue: store.get(key), newValue };
        store.set(key, newValue);
      }
      onChanged.emit(changes, "local");
    }),
    remove: vi.fn(async (keys: string[]) => {
      const changes: Record<string, chrome.storage.StorageChange> = {};
      for (const key of keys) {
        if (store.has(key)) changes[key] = { oldValue: store.get(key) };
        store.delete(key);
      }
      onChanged.emit(changes, "local");
    })
  };
  return { onChanged, local };
}
