import * as React from "react"
import { Mic, MicOff } from "lucide-react"
import { toast } from "sonner"

import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import {
  createSpeechRecognition,
  getSpeechRecognition,
  type SpeechRecognitionSession,
} from "@/lib/speech-recognition"
import { cn } from "@/lib/utils"

export function VoiceInputButton({
  onTranscript,
}: {
  onTranscript: (text: string) => void
}) {
  const recognitionRef = React.useRef<SpeechRecognitionSession | null>(null)
  const transcriptRef = React.useRef(onTranscript)
  const [recording, setRecording] = React.useState(false)
  const Recognition = getSpeechRecognition()

  React.useEffect(() => {
    transcriptRef.current = onTranscript
  }, [onTranscript])

  const abortRecording = React.useCallback(() => {
    const recognition = recognitionRef.current
    if (!recognition) return
    recognitionRef.current = null
    recognition.onresult = null
    recognition.onerror = null
    recognition.onend = null
    recognition.abort()
  }, [])

  React.useEffect(() => abortRecording, [abortRecording])

  function toggleRecording() {
    if (recognitionRef.current) {
      recognitionRef.current.stop()
      return
    }
    if (!Recognition) return

    const recognition = createSpeechRecognition(
      Recognition,
      (transcript) => transcriptRef.current(transcript),
      () =>
        toast.error(
          "Voice input couldn’t start or finish. Check microphone access and try again.",
        ),
      () => {
        recognitionRef.current = null
        setRecording(false)
      },
    )
    try {
      recognition.start()
      recognitionRef.current = recognition
      setRecording(true)
    } catch {
      toast.error("Voice input couldn’t start.")
    }
  }

  const label = !Recognition
    ? "Voice input is unavailable in this runtime"
    : recording
      ? "Stop voice input"
      : "Start voice input"
  const Icon = Recognition ? Mic : MicOff

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          aria-label={label}
          aria-pressed={recording}
          aria-disabled={!Recognition}
          onClick={toggleRecording}
          className={cn(
            "grid size-7 shrink-0 place-items-center rounded-full text-muted-ink hover:bg-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-ring",
            Recognition ? "cursor-pointer" : "cursor-not-allowed opacity-60",
            recording && "bg-brand-soft text-brand-text",
          )}
        >
          <Icon className="size-3.5" aria-hidden="true" />
        </button>
      </TooltipTrigger>
      <TooltipContent side="top">{label}</TooltipContent>
    </Tooltip>
  )
}
