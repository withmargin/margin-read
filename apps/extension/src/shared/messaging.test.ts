import { afterEach, expect, expectTypeOf, it, vi } from "vitest";
import { sendPage, sendWorker } from "./messaging";
import { DEFAULT_SETTINGS } from "./defaults";

afterEach(() => vi.unstubAllGlobals());
it("rejects malformed successes for the expected message type", async () => {
  const sendMessage = vi.fn().mockResolvedValue({
    ok: true,
    results: [{ id: "x", text: 42 }],
    models: [{}],
    settings: "invalid"
  });
  vi.stubGlobal("chrome", { runtime: { sendMessage }, tabs: { sendMessage } });
  for (const reply of [
    await sendWorker({ type: "GET_SETTINGS" }),
    await sendWorker({ type: "LIST_MODELS", settings: DEFAULT_SETTINGS }),
    await sendWorker({ type: "TRANSLATE_BATCH", segments: [] }),
    await sendPage(1, { type: "GET_PAGE_STATE" })
  ]) {
    expect(reply.ok).toBe(false);
    if (!reply.ok) expect(reply.error).toMatch(/Invalid response/);
  }
  sendMessage.mockResolvedValueOnce(undefined);
  expect(await sendWorker({ type: "CLEAR_CACHE" })).toMatchObject({ ok: false });
});

it("distinguishes unsuccessful replies from transport rejections", async () => {
  const sendMessage = vi
    .fn()
    .mockResolvedValueOnce({ ok: false, error: "Quota" })
    .mockRejectedValueOnce(new Error("Disconnected"));
  vi.stubGlobal("chrome", { runtime: { sendMessage } });
  expect(await sendWorker({ type: "TRANSLATE_BATCH", segments: [] })).toEqual({
    ok: false,
    error: "Quota"
  });
  await expect(sendWorker({ type: "GET_SETTINGS" })).rejects.toThrow("Disconnected");
});

it("keeps incomplete batches and worker-only messages out of the wrong channels", () => {
  expectTypeOf<{ type: "TRANSLATE_BATCH" }>().not.toExtend<Parameters<typeof sendWorker>[0]>();
  expectTypeOf<{ type: "CLEAR_CACHE" }>().not.toExtend<Parameters<typeof sendPage>[1]>();
});
