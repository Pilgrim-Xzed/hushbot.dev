import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { speakLocally, startLocalDictation } from "./local-speech";

class LocalRecognition {
  static available = vi.fn().mockResolvedValue("available");
  static install = vi.fn();
  static instances: LocalRecognition[] = [];
  processLocally = false;
  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: { results: { transcript: string }[][] }) => void) | null = null;
  onerror: ((event: { error: string; message?: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  stop = vi.fn();
  abort = vi.fn();
  constructor() {
    LocalRecognition.instances.push(this);
  }
}

const callbacks = () => ({ onText: vi.fn(), onEnd: vi.fn(), onError: vi.fn() });
const latest = () => LocalRecognition.instances.at(-1) as LocalRecognition;

beforeEach(() => {
  vi.useFakeTimers();
  LocalRecognition.available = vi.fn().mockResolvedValue("available");
  LocalRecognition.install = vi.fn();
  LocalRecognition.instances = [];
  vi.stubGlobal("SpeechRecognition", LocalRecognition);
  vi.stubGlobal("navigator", { language: "en-GB" });
});

afterEach(() => {
  latest()?.onend?.();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("dictation starts only with a confirmed installed on-device language", async () => {
  const session = await startLocalDictation(callbacks());
  expect(LocalRecognition.available).toHaveBeenCalledWith({
    langs: ["en-GB"],
    processLocally: true,
  });
  expect(latest()).toMatchObject({ processLocally: true, lang: "en-GB", interimResults: true });
  expect(latest().start).toHaveBeenCalledOnce();
  expect(LocalRecognition.install).not.toHaveBeenCalled();
  session.cancel();
});

test.each(["unavailable", "downloadable", "downloading", "unknown"])(
  "%s language never requests the microphone or downloads anything",
  async (availability) => {
    LocalRecognition.available.mockResolvedValue(availability);
    await expect(startLocalDictation(callbacks())).rejects.toThrow("On-device dictation");
    expect(latest().start).not.toHaveBeenCalled();
    expect(LocalRecognition.install).not.toHaveBeenCalled();
  },
);

test("legacy recognizers without processLocally never start", async () => {
  class LegacyRecognition extends LocalRecognition {
    constructor() {
      super();
      Reflect.deleteProperty(this, "processLocally");
    }
  }
  vi.stubGlobal("SpeechRecognition", LegacyRecognition);
  await expect(startLocalDictation(callbacks())).rejects.toThrow("On-device dictation");
  expect(LocalRecognition.available).not.toHaveBeenCalled();
  expect(latest().start).not.toHaveBeenCalled();
});

test("a prefixed recognizer without local capability never starts", async () => {
  vi.stubGlobal("SpeechRecognition", undefined);
  const webkit = vi.fn();
  vi.stubGlobal("webkitSpeechRecognition", webkit);
  await expect(startLocalDictation(callbacks())).rejects.toThrow("On-device dictation");
  expect(webkit).not.toHaveBeenCalled();
});

test("a prefixed recognizer uses the same installed on-device language gate", async () => {
  vi.stubGlobal("SpeechRecognition", undefined);
  vi.stubGlobal("webkitSpeechRecognition", LocalRecognition);
  const session = await startLocalDictation(callbacks());
  expect(LocalRecognition.available).toHaveBeenCalledWith({
    langs: ["en-GB"],
    processLocally: true,
  });
  expect(latest().processLocally).toBe(true);
  expect(latest().start).toHaveBeenCalledOnce();
  session.cancel();
  LocalRecognition.available.mockResolvedValue("downloadable");
  await expect(startLocalDictation(callbacks())).rejects.toThrow("On-device dictation");
  expect(latest().start).not.toHaveBeenCalled();
  expect(LocalRecognition.install).not.toHaveBeenCalled();
});

test("availability errors disclose no browser or service details", async () => {
  LocalRecognition.available.mockRejectedValue(new Error("private service details"));
  await expect(startLocalDictation(callbacks())).rejects.toThrow(
    "On-device dictation isn’t available here. You can type instead.",
  );
  expect(latest().start).not.toHaveBeenCalled();
});

test("results replace the previous aggregate and stop allows final words to arrive", async () => {
  const events = callbacks();
  const session = await startLocalDictation(events);
  latest().onresult?.({ results: [[{ transcript: "Hello " }], [{ transcript: " wor" }]] });
  latest().onresult?.({ results: [[{ transcript: "Hello " }], [{ transcript: " world " }]] });
  expect(events.onText.mock.calls).toEqual([["Hello wor"], ["Hello world"]]);
  session.stop();
  session.stop();
  expect(latest().stop).toHaveBeenCalledOnce();
  latest().onresult?.({ results: [[{ transcript: "Hello world." }]] });
  latest().onend?.();
  session.cancel();
  vi.runAllTimers();
  expect(events.onText).toHaveBeenLastCalledWith("Hello world.");
  expect(events.onEnd).toHaveBeenCalledOnce();
  expect(latest().abort).not.toHaveBeenCalled();
  expect(latest().onresult).toBeNull();
});

test("a recorder that never finishes stopping is aborted after its final-result grace period", async () => {
  const events = callbacks();
  const session = await startLocalDictation(events);
  session.stop();
  vi.advanceTimersByTime(1_000);
  expect(latest().abort).toHaveBeenCalledOnce();
  expect(events.onEnd).toHaveBeenCalledOnce();
});

test("dictation cannot hold the microphone beyond one minute", async () => {
  const events = callbacks();
  const session = await startLocalDictation(events);
  vi.advanceTimersByTime(59_999);
  expect(latest().abort).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  session.cancel();
  expect(latest().abort).toHaveBeenCalledOnce();
  expect(events.onEnd).toHaveBeenCalledOnce();
  expect(latest().onresult).toBeNull();
});

test("cancellation while availability is pending rejects promptly and never starts later", async () => {
  let resolveAvailability: (value: string) => void = () => {};
  LocalRecognition.available.mockReturnValue(
    new Promise<string>((resolve) => {
      resolveAvailability = resolve;
    }),
  );
  const controller = new AbortController();
  const events = callbacks();
  const promise = startLocalDictation(events, controller.signal);
  controller.abort();
  await expect(promise).rejects.toMatchObject({ name: "AbortError" });
  resolveAvailability("available");
  await Promise.resolve();
  expect(latest().start).not.toHaveBeenCalled();
  expect(events.onEnd).not.toHaveBeenCalled();
});

test("an already cancelled request does not check availability", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(startLocalDictation(callbacks(), controller.signal)).rejects.toMatchObject({
    name: "AbortError",
  });
  expect(LocalRecognition.available).not.toHaveBeenCalled();
});

test("aborting a listening session stops capture and prevents stale callbacks", async () => {
  const controller = new AbortController();
  const events = callbacks();
  const session = await startLocalDictation(events, controller.signal);
  const staleResult = latest().onresult;
  const staleEnd = latest().onend;
  controller.abort();
  staleResult?.({ results: [[{ transcript: "Late words" }]] });
  staleEnd?.();
  session.cancel();
  expect(latest().abort).toHaveBeenCalledOnce();
  expect(events.onText).not.toHaveBeenCalled();
  expect(events.onEnd).toHaveBeenCalledOnce();
  expect(events.onError).not.toHaveBeenCalled();
});

test("recognition errors use fixed text and release the microphone once", async () => {
  const events = callbacks();
  const session = await startLocalDictation(events);
  latest().onerror?.({ error: "not-allowed", message: "private device details" });
  session.cancel();
  expect(events.onError).toHaveBeenCalledExactlyOnceWith(
    "Microphone access is blocked. Allow it in system settings.",
  );
  expect(events.onEnd).toHaveBeenCalledOnce();
  expect(latest().abort).toHaveBeenCalledOnce();
});

class LocalUtterance {
  voice: SpeechSynthesisVoice | null = null;
  lang = "";
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public text: string) {}
}

function synthesis(voices = [{ localService: true, lang: "en-GB", name: "Local" }]) {
  const engine = {
    speaking: false,
    pending: false,
    getVoices: vi.fn(() => voices),
    speak: vi.fn<(utterance: LocalUtterance) => void>(),
    cancel: vi.fn(),
  };
  vi.stubGlobal("speechSynthesis", engine);
  vi.stubGlobal("SpeechSynthesisUtterance", LocalUtterance);
  return engine;
}

test("playback explicitly picks a local language voice over a remote default", () => {
  const engine = synthesis([
    { localService: false, lang: "en-GB", name: "Remote" },
    { localService: true, lang: "en-GB", name: "Local" },
  ]);
  const end = vi.fn();
  const error = vi.fn();
  const cleanup = speakLocally("Hello", end, error);
  const utterance = engine.speak.mock.calls[0]?.[0];
  expect(utterance).toMatchObject({ text: "Hello", voice: { localService: true }, lang: "en-GB" });
  utterance?.onend?.();
  engine.speaking = true;
  cleanup();
  expect(end).toHaveBeenCalledOnce();
  expect(error).not.toHaveBeenCalled();
  expect(engine.cancel).not.toHaveBeenCalled();
});

test.each([
  { voices: [] },
  { voices: [{ localService: false, lang: "en-GB", name: "Remote" }] },
  { voices: [{ localService: true, lang: "fr-FR", name: "Local French" }] },
])("unavailable local language never falls back to a remote voice", ({ voices }) => {
  const engine = synthesis(voices);
  expect(() => speakLocally("Hello", vi.fn(), vi.fn())).toThrow("No local voice is available");
  expect(engine.speak).not.toHaveBeenCalled();
  expect(engine.cancel).not.toHaveBeenCalled();
});

test.each(["speaking", "pending"] as const)("playback does not interrupt %s speech", (state) => {
  const engine = synthesis();
  engine[state] = true;
  expect(() => speakLocally("Hello", vi.fn(), vi.fn())).toThrow("Another voice is playing");
  expect(engine.speak).not.toHaveBeenCalled();
  expect(engine.cancel).not.toHaveBeenCalled();
});

test("cleanup cancels its own utterance once and never reports a stale completion", () => {
  const engine = synthesis();
  const end = vi.fn();
  const cleanup = speakLocally("Hello", end, vi.fn());
  const staleEnd = engine.speak.mock.calls[0]?.[0].onend;
  cleanup();
  cleanup();
  staleEnd?.();
  expect(engine.cancel).toHaveBeenCalledOnce();
  expect(end).not.toHaveBeenCalled();
});

test("closing while our utterance is pending cancels it before it can speak", () => {
  const engine = synthesis();
  const end = vi.fn();
  const cleanup = speakLocally("Hello", end, vi.fn());
  engine.pending = true;
  cleanup();
  expect(engine.cancel).toHaveBeenCalledOnce();
  engine.speak.mock.calls[0]?.[0].onend?.();
  expect(end).not.toHaveBeenCalled();
});

test("voice errors contain no service text and release helper ownership", () => {
  const engine = synthesis();
  const error = vi.fn();
  speakLocally("Hello", vi.fn(), error);
  engine.speak.mock.calls[0]?.[0].onerror?.();
  expect(error).toHaveBeenCalledExactlyOnceWith("Couldn’t play the local voice. Try again.");
  const cleanup = speakLocally("Again", vi.fn(), vi.fn());
  cleanup();
});
