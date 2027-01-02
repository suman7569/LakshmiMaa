import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import {
  deleteRecording,
  exportRecording,
  importRecording,
  listRecordings,
  playFrames,
  recordBinary,
  startRecording,
  stopPlaying,
  stopRecording,
  type Frame,
} from "./replay";

const MB = 1024 * 1024;
const text = (frames: unknown, name: unknown = "x") =>
  JSON.stringify({ name, frames });

beforeEach(async () => {
  for (const name of await listRecordings()) {
    await deleteRecording(name);
  }
});

describe("recordings", () => {
  it("records, lists, exports, imports and deletes", async () => {
    startRecording();
    recordBinary(Uint8Array.from([0, 255, 128]).buffer, 1_000);
    recordBinary(Uint8Array.from([7]).buffer, 1_000);
    expect(await stopRecording("a")).toEqual({
      frames: 2,
      bytes: 4,
      full: false,
    });
    await importRecording("b", await exportRecording("a"));
    expect(await listRecordings()).toEqual(["a", "b"]);
    const copy = JSON.parse(await exportRecording("b")) as { frames: Frame[] };
    expect(copy.frames).toEqual([
      { at: 1_000, base64: "AP+A" },
      { at: 1_000, base64: "Bw==" },
    ]);
    await deleteRecording("a");
    await expect(exportRecording("a")).rejects.toThrow("not found");
    await expect(stopRecording("c")).rejects.toThrow("No recording");
  });

  it("stops at 20 MB and says so", async () => {
    startRecording();
    for (let index = 0; index < 21; index += 1) {
      recordBinary(new ArrayBuffer(MB), index + 1);
    }
    recordBinary(new ArrayBuffer(1), 99);
    expect(await stopRecording("big")).toEqual({
      frames: 20,
      bytes: 20 * MB,
      full: true,
    });
  }, 30_000);

  it.each([
    ["not JSON", "{"],
    ["null", "null"],
    ["no frames", "{}"],
    ["a null frame", text([null])],
    ["a text time", text([{ at: "1", base64: "AQ==" }])],
    ["time 0", text([{ at: 0, base64: "AQ==" }])],
    ["a broken time", text([{ at: 1.5, base64: "AQ==" }])],
    [
      "time going back",
      text([
        { at: 2, base64: "AQ==" },
        { at: 1, base64: "AQ==" },
      ]),
    ],
    ["empty data", text([{ at: 1, base64: "" }])],
    ["bad data", text([{ at: 1, base64: "@@@" }])],
    ["data without padding", text([{ at: 1, base64: "AQ" }])],
    ["over 20 MB", text([{ at: 1, base64: "A".repeat(28 * MB) }])],
  ])("does not import %s", async (_name, value) => {
    await expect(importRecording("bad", value)).rejects.toThrow("not a valid");
    expect(await listRecordings()).toEqual([]);
  });
});

describe("playFrames", () => {
  const frames: Frame[] = Array.from({ length: 1_200 }, (_, index) => ({
    at: index + 1,
    base64: "AQ==",
  }));

  it("plays every frame in order at speed 0", async () => {
    const times: number[] = [];
    await playFrames(frames, 0, (data, at) => {
      expect(data.byteLength).toBe(1);
      times.push(at);
    });
    expect(times).toEqual(frames.map((frame) => frame.at));
  });

  it("stops in the middle and plays nothing for an empty list", async () => {
    let count = 0;
    await playFrames(frames, 0, () => {
      count += 1;
      if (count === 3) {
        stopPlaying();
      }
    });
    expect(count).toBe(3);
    await playFrames([], 1, () => expect.unreachable());
  });

  it("rejects on an error instead of hanging", async () => {
    await expect(
      playFrames([{ at: 1, base64: "@" }], 0, () => undefined),
    ).rejects.toThrow();
  });
});
