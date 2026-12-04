interface SpeechRecognitionResultEvent extends Event {
  results: ArrayLike<ArrayLike<{ transcript: string }>>
}

export interface SpeechRecognitionSession extends EventTarget {
  lang: string
  start(): void
  stop(): void
  abort(): void
  onresult: ((event: SpeechRecognitionResultEvent) => void) | null
  onerror: (() => void) | null
  onend: (() => void) | null
}

export function getSpeechRecognition() {
  if (typeof window === "undefined") return undefined
  const speechWindow = window as Window & {
    SpeechRecognition?: new () => SpeechRecognitionSession
    webkitSpeechRecognition?: new () => SpeechRecognitionSession
  }
  return speechWindow.SpeechRecognition ?? speechWindow.webkitSpeechRecognition
}

export function createSpeechRecognition(
  Recognition: new () => SpeechRecognitionSession,
  onTranscript: (text: string) => void,
  onError: () => void,
  onEnd: () => void,
): SpeechRecognitionSession {
  const recognition = new Recognition()
  recognition.lang = navigator.language
  recognition.onresult = ({ results }) => {
    const transcript = Array.from(results, (result) => result[0]?.transcript)
      .filter(Boolean)
      .join(" ")
      .trim()
    if (transcript) onTranscript(transcript)
  }
  recognition.onerror = onError
  recognition.onend = onEnd
  return recognition
}
