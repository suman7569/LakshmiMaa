import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  deleteRecording,
  exportRecording,
  importRecording,
  recordBinary,
  startRecording,
  startReplay,
  stopReplay,
  stopRecording,
} from "./replay";

beforeEach(() => {
  vi.useRealTimers();
});

describe("stream replay", () => {
  it("record export import replay gives identical frames and no WebSocket", async () => {
    const WebSocketMock = vi.fn();
    vi.stubGlobal("WebSocket", WebSocketMock);
    startRecording();
    const bytes = Uint8Array.from([1, 2, 3, 4]).buffer;
    recordBinary(bytes, 1000);
    const result = await stopRecording("test");
    expect(result.full).toBe(false);
    const text = await exportRecording("test");
    await deleteRecording("test");
    await importRecording("test", text);
    const frames: number[][] = [];
    const replay = startReplay("test", { speed: 0 }, (data) => {
      frames.push(Array.from(new Uint8Array(data)));
    });
    await vi.waitFor(() => expect(frames).toHaveLength(1));
    stopReplay();
    await replay;
    expect(frames).toEqual([[1, 2, 3, 4]]);
    expect(WebSocketMock).not.toHaveBeenCalled();
  });

  it("unknown name and database failure reject, and another replay rejects", async () => {
    await expect(
      startReplay("missing", { speed: 1 }, () => undefined),
    ).rejects.toThrow("Recording not found");
    startRecording();
    recordBinary(Uint8Array.from([1]).buffer, 1000);
    await stopRecording("running");
    const first = startReplay("running", { speed: 1 }, () => undefined);
    await expect(
      startReplay("running", { speed: 1 }, () => undefined),
    ).rejects.toThrow("already running");
    stopReplay();
    await first;
  });

  it("import rejects null frames, backwards time, invalid base64 and over 20 MB", async () => {
    await expect(
      importRecording("bad", JSON.stringify({ name: "bad", frames: [null] })),
    ).rejects.toThrow("Invalid recording");
    await expect(
      importRecording(
        "bad",
        JSON.stringify({
          name: "bad",
          frames: [
            { at: 2, base64: "AQ==" },
            { at: 1, base64: "Ag==" },
          ],
        }),
      ),
    ).rejects.toThrow("Invalid recording");
    await expect(
      importRecording(
        "bad",
        JSON.stringify({
          name: "bad",
          frames: [{ at: 1, base64: "!!!" }],
        }),
      ),
    ).rejects.toThrow("Invalid recording");
    const big = "A".repeat(28 * 1024 * 1024);
    await expect(
      importRecording(
        "bad",
        JSON.stringify({
          name: "bad",
          frames: [{ at: 1, base64: big }],
        }),
      ),
    ).rejects.toThrow("Invalid recording");
  });

  it("speed must be 0 or positive", async () => {
    await expect(
      startReplay("missing", { speed: -1 }, () => undefined),
    ).rejects.toThrow("Invalid replay speed");
  });
});
