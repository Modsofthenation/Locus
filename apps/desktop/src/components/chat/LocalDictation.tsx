import { useEffect, useRef, useState } from "react";

type Dictation = {
  processLocally: boolean;
  lang: string;
  start: () => void;
  abort: () => void;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onend: () => void;
  onerror: () => void;
};
function IconMic() {
  return (
    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="5.5" y="1.5" width="5" height="9" rx="2.5" stroke="currentColor" strokeWidth="1.4" />
      <path
        d="M3 7.5a5 5 0 0 0 10 0M8 12.5v2"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
      />
    </svg>
  );
}

/**
 * On-device dictation. `compact` renders an icon-only mic for the composer footer;
 * the button keeps "Dictate" / "Stop dictation" as its accessible name.
 */
export function LocalDictation({
  insert,
  compact = false,
}: {
  insert: (s: string) => void;
  compact?: boolean;
}) {
  const current = useRef<Dictation | null>(null);
  const [listening, setListening] = useState(false),
    [error, setError] = useState(false);
  useEffect(
    () => () => {
      current.current?.abort();
      current.current = null;
    },
    [],
  );
  const engine = window as unknown as {
    SpeechRecognition?: new () => Dictation;
    webkitSpeechRecognition?: new () => Dictation;
  };
  const Local = engine.SpeechRecognition ?? engine.webkitSpeechRecognition;
  if (!Local || !("processLocally" in Local.prototype)) return null;
  return (
    <>
      <button
        type="button"
        className={compact ? "btn small ghost composer-dictate" : "btn small"}
        aria-pressed={listening}
        aria-label={compact ? (listening ? "Stop dictation" : "Dictate") : undefined}
        title={listening ? "Stop dictation" : "Dictate (on-device)"}
        onClick={() => {
          if (listening) {
            current.current?.abort();
            return;
          }
          setError(false);
          try {
            const local = new Local();
            local.processLocally = true;
            local.lang = navigator.language;
            if (!local.processLocally) return;
            local.onresult = (e) => {
              const value = e.results[0]?.[0]?.transcript;
              if (value && local === current.current) insert(value);
            };
            local.onend = () => setListening(false);
            local.onerror = () => setError(true);
            current.current = local;
            local.start();
            setListening(true);
          } catch {
            setError(true);
          }
        }}
      >
        {compact ? <IconMic /> : listening ? "Stop dictation" : "Dictate"}
      </button>
      {error && <small role="alert">Check microphone access and the local language pack.</small>}
    </>
  );
}
