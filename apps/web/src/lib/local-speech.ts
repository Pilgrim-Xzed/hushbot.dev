const DICTATION_UNAVAILABLE = "On-device dictation isn’t available here. You can type instead.";
const DICTATION_FAILED = "Couldn’t hear you. Try recording again.";
const MICROPHONE_BLOCKED = "Microphone access is blocked. Allow it in system settings.";
const VOICE_UNAVAILABLE = "No local voice is available. Install a voice in system settings.";
const VOICE_BUSY = "Another voice is playing. Wait for it to finish.";
const SESSION_LIMIT_MS = 60_000;

type Recognition = {
  processLocally: boolean;
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};

type RecognitionConstructor = {
  new (): Recognition;
  available(options: { langs: string[]; processLocally: true }): Promise<string>;
};

export type DictationCallbacks = {
  /** The entire current transcript, including the latest interim words. */
  onText(text: string): void;
  onEnd(): void;
  onError(message: string): void;
};

function abortError(): DOMException {
  return new DOMException("Dictation cancelled.", "AbortError");
}

function checkAvailability(available: Promise<string>, signal?: AbortSignal): Promise<string> {
  if (!signal) return available;
  return new Promise((resolve, reject) => {
    const cancel = () => {
      signal.removeEventListener("abort", cancel);
      reject(abortError());
    };
    signal.addEventListener("abort", cancel, { once: true });
    if (signal.aborted) cancel();
    available.then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
  });
}

/** Never starts a microphone unless an installed, explicitly on-device recognizer is available. */
export async function startLocalDictation(
  callbacks: DictationCallbacks,
  signal?: AbortSignal,
): Promise<{ stop(): void; cancel(): void }> {
  if (signal?.aborted) throw abortError();
  const speech = window as unknown as {
    SpeechRecognition?: RecognitionConstructor;
    webkitSpeechRecognition?: RecognitionConstructor;
  };
  const Constructor = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
  const language = navigator.language || "en-US";
  let recognition: Recognition;
  try {
    if (!Constructor || typeof Constructor.available !== "function") {
      throw new Error(DICTATION_UNAVAILABLE);
    }
    recognition = new Constructor();
    if (!("processLocally" in recognition)) throw new Error(DICTATION_UNAVAILABLE);
    recognition.processLocally = true;
    if (recognition.processLocally !== true) throw new Error(DICTATION_UNAVAILABLE);
    const available = await checkAvailability(
      Constructor.available({ langs: [language], processLocally: true }),
      signal,
    );
    if (available !== "available") throw new Error(DICTATION_UNAVAILABLE);
  } catch {
    if (signal?.aborted) throw abortError();
    throw new Error(DICTATION_UNAVAILABLE);
  }
  if (signal?.aborted) throw abortError();

  recognition.lang = language;
  recognition.continuous = true;
  recognition.interimResults = true;
  let ended = false;
  let stopping = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  const cleanup = () => {
    clearTimeout(timer);
    clearTimeout(flushTimer);
    signal?.removeEventListener("abort", cancel);
    recognition.onresult = null;
    recognition.onerror = null;
    recognition.onend = null;
  };
  const finish = () => {
    if (ended) return;
    ended = true;
    cleanup();
    callbacks.onEnd();
  };
  const cancel = () => {
    if (ended) return;
    ended = true;
    cleanup();
    try {
      recognition.abort();
    } catch {
      // There may already be no active microphone.
    }
    callbacks.onEnd();
  };
  const stop = () => {
    if (ended || stopping) return;
    stopping = true;
    // stop() releases the microphone and lets the final result arrive.
    flushTimer = setTimeout(cancel, 1_000);
    try {
      recognition.stop();
    } catch {
      cancel();
    }
  };
  recognition.onresult = (event) => {
    if (ended) return;
    callbacks.onText(
      Array.from(event.results)
        .map((result) => result[0]?.transcript.trim() ?? "")
        .filter(Boolean)
        .join(" "),
    );
  };
  recognition.onerror = (event) => {
    if (ended) return;
    callbacks.onError(
      event.error === "not-allowed" || event.error === "service-not-allowed"
        ? MICROPHONE_BLOCKED
        : event.error === "language-not-supported" || event.error === "network"
          ? DICTATION_UNAVAILABLE
          : DICTATION_FAILED,
    );
    cancel();
  };
  recognition.onend = finish;
  signal?.addEventListener("abort", cancel, { once: true });
  try {
    recognition.start();
  } catch {
    ended = true;
    cleanup();
    throw new Error(MICROPHONE_BLOCKED);
  }
  if (!ended) timer = setTimeout(cancel, SESSION_LIMIT_MS);
  return { stop, cancel };
}

let activeSpeech: SpeechSynthesisUtterance | undefined;

/** Uses only an installed local voice; never substitutes the browser's default voice. */
export function speakLocally(
  text: string,
  onEnd: () => void,
  onError: (message: string) => void,
): () => void {
  const synthesis = window.speechSynthesis;
  if (!synthesis || typeof window.SpeechSynthesisUtterance !== "function") {
    throw new Error(VOICE_UNAVAILABLE);
  }
  if (activeSpeech || synthesis.speaking || synthesis.pending) throw new Error(VOICE_BUSY);
  const language = (navigator.language || "en-US").toLowerCase();
  const voices = synthesis.getVoices().filter((voice) => voice.localService === true);
  const voice =
    voices.find((item) => item.lang.toLowerCase() === language) ??
    voices.find((item) => item.lang.toLowerCase().split("-")[0] === language.split("-")[0]);
  if (!voice) throw new Error(VOICE_UNAVAILABLE);
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.voice = voice;
  utterance.lang = voice.lang;
  let ended = false;
  let disposed = false;
  const finish = () => {
    if (ended) return false;
    ended = true;
    if (activeSpeech === utterance) activeSpeech = undefined;
    utterance.onend = null;
    utterance.onerror = null;
    return !disposed;
  };
  utterance.onend = () => {
    if (finish()) onEnd();
  };
  utterance.onerror = () => {
    if (finish()) onError("Couldn’t play the local voice. Try again.");
  };
  activeSpeech = utterance;
  try {
    synthesis.speak(utterance);
  } catch {
    finish();
    throw new Error(VOICE_UNAVAILABLE);
  }
  return () => {
    if (ended || disposed) return;
    disposed = true;
    // The utterance may still be queued when its panel closes. Cancel our
    // active session before it can start speaking after cleanup.
    if (activeSpeech === utterance) {
      finish();
      synthesis.cancel();
    }
  };
}
