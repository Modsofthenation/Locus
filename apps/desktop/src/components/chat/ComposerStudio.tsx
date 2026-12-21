import { PromptTools, fillVariables } from "./PromptTools";
import { useEffect, useRef, useState } from "react";
import {
  type AgentSession,
  firstOversizeAttachment,
  chatInputError,
  supportsPromptCompletion,
  isLocalOpenAiBase,
} from "@locus/shared";
import { Modal } from "../layout/Modal";
import { useStore } from "@/state/store";
import { api } from "@/lib/api";
import { pref, savePref } from "@/lib/chatWorkspace";
import { RichPreview } from "./ChatActivity";

function Annotate({ file, apply }: { file: File; apply: (f: File) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [version, reset] = useState(0);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    createImageBitmap(file)
      .then((image) => {
        const target = canvas.current;
        if (target && active) {
          const scale = Math.min(1, 2400 / Math.max(image.width, image.height));
          target.width = image.width * scale;
          target.height = image.height * scale;
          target.getContext("2d")?.drawImage(image, 0, 0, target.width, target.height);
        }
        image.close();
      })
      .catch(() => setError("Could not open this image."));
    return () => {
      active = false;
    };
  }, [file, version]);
  return (
    <>
      <p>Draw on the image to mark an area. Applying replaces the pending attachment with a PNG.</p>
      <canvas
        ref={canvas}
        aria-label="Draw on screenshot"
        onPointerDown={(e) => {
          const target = e.currentTarget;
          target.setPointerCapture(e.pointerId);
          const ctx = target.getContext("2d")!;
          ctx.strokeStyle = "#ff4136";
          ctx.lineWidth = Math.max(3, target.width / 160);
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(
            (e.nativeEvent.offsetX * target.width) / target.clientWidth,
            (e.nativeEvent.offsetY * target.height) / target.clientHeight,
          );
        }}
        onPointerMove={(e) => {
          const t = e.currentTarget;
          if (!t.hasPointerCapture(e.pointerId)) return;
          const ctx = t.getContext("2d")!;
          ctx.lineTo(
            (e.nativeEvent.offsetX * t.width) / t.clientWidth,
            (e.nativeEvent.offsetY * t.height) / t.clientHeight,
          );
          ctx.stroke();
        }}
      />
      {error && <p role="alert">{error}</p>}
      <button className="btn" onClick={() => reset(version + 1)}>
        Reset image
      </button>
      <button
        className="btn"
        onClick={() =>
          canvas.current?.toBlob((blob) => {
            if (!blob) return;
            const result = new File([blob], file.name.replace(/\.[^.]+$/, "") + ".png", {
              type: "image/png",
            });
            const invalid = firstOversizeAttachment([result]);
            if (invalid) setError(invalid);
            else apply(result);
          })
        }
      >
        Apply annotation
      </button>
    </>
  );
}

export function ComposerStudio({
  selection = "",
  session,
  text,
  files,
  replace,
  replaceFile,
  close,
}: {
  session: AgentSession;
  selection?: string;
  text: string;
  files: File[];
  replace: (t: string) => void;
  replaceFile: (old: File, next: File) => void;
  close: () => void;
}) {
  const { state } = useStore();
  const [value, setValue] = useState(text);
  const [preview, setPreview] = useState("Edit");
  const [templates, setTemplates] = useState(() => pref<string[]>("templates", []));
  const [image, setImage] = useState<File>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const provider = state.config?.providers.find((p) => p.id === session.providerId);
  const [improved, compare] = useState("");
  const [undo, setUndo] = useState<string>();
  const [discard, setDiscard] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const proposal = useRef<HTMLElement>(null);
  useEffect(() => {
    if (discard) keep.current?.focus();
    else if (preview === "Edit") {
      const input = editor.current;
      input?.focus();
      input?.setSelectionRange(input.value.length, input.value.length);
    }
  }, [discard, preview]);
  useEffect(() => {
    (error ? feedback : proposal).current?.scrollIntoView?.({ block: "nearest" });
  }, [error, improved]);
  function requestClose() {
    if (discard) setDiscard(false);
    else if (value !== text) setDiscard(true);
    else close();
  }
  const history = session.messages.filter((m) => m.role === "user" && !m.hidden).reverse();
  function update(next: string) {
    setUndo(value);
    setValue(next);
    setPreview("Edit");
  }
  function save(rows: string[]) {
    if (savePref("templates", rows)) setTemplates(rows);
    else setError("Could not save templates on this device.");
  }
  async function enhance() {
    const c = new AbortController();
    abort.current = c;
    setError("");
    compare("");
    setBusy(true);
    try {
      const result = await api.discuss(
        session.id,
        {
          providerId: session.providerId,
          model: session.model,
          prompt:
            "Rewrite this draft as a clear coding request. Keep its meaning and constraints. Return only the revised draft, without solving the task.\n\n" +
            value,
        },
        c.signal,
      );
      if (!c.signal.aborted) compare(result.text);
    } catch (e) {
      if (!c.signal.aborted) setError(e instanceof Error ? e.message : "Unable to enhance draft");
    } finally {
      abort.current = null;
      setBusy(false);
    }
  }
  return (
    <Modal portal titleId="studio-title" className="chat-studio" onClose={requestClose}>
      <h2 id="studio-title">Compose</h2>
      <div className="chat-row" inert={discard}>
        {["Edit", "Markdown", "HTML", "Mermaid"].map((t) => (
          <button
            className="btn small"
            key={t}
            aria-pressed={preview === t}
            onClick={() => setPreview(t)}
          >
            {t}
          </button>
        ))}
      </div>
      <div className="chat-studio-body" inert={discard}>
        {preview === "Edit" ? (
          <textarea
            ref={editor}
            aria-label="Expanded draft"
            rows={10}
            value={value}
            disabled={busy}
            onChange={(e) => setValue(e.target.value)}
          />
        ) : (
          <RichPreview language={preview.toLowerCase()} source={value} />
        )}
        <div className="chat-row">
          <button
            disabled={busy || undo === undefined || undo === value}
            className="btn small"
            onClick={() => undo !== undefined && update(undo)}
          >
            Undo replacement
          </button>
          <button
            className="btn small"
            disabled={!value.trim()}
            onClick={() => save([value, ...templates.filter((t) => t !== value)])}
          >
            Save template
          </button>
          {provider?.enabled &&
            supportsPromptCompletion(provider) &&
            (!session.offline || isLocalOpenAiBase(provider.baseUrl)) && (
              <button
                disabled={busy || !value.trim()}
                className="btn small"
                onClick={() => void enhance()}
              >
                {busy ? "Improving draft…" : "Enhance with " + session.model}
              </button>
            )}
        </div>
        {improved && (
          <section ref={proposal} className="desk-card">
            <strong>Proposed prompt</strong>
            <pre>{improved}</pre>
            <button
              className="btn"
              onClick={() => {
                update(improved);
                compare("");
              }}
            >
              Use improvement
            </button>
            <button className="btn" onClick={() => compare("")}>
              Keep original
            </button>
          </section>
        )}
        <PromptTools {...{ session, value, update, files, selection }} />
        <details>
          <summary>Templates · {templates.length}</summary>
          <small>Use {"{{variable}}"} for fields to fill when inserting.</small>
          {templates.map((t, i) => (
            <div className="chat-row" key={i}>
              <button
                disabled={busy}
                className="chat-result"
                onClick={async () => {
                  const filled = await fillVariables(t);
                  if (filled != null) update(filled);
                }}
              >
                {t.slice(0, 95)}
              </button>
              <button className="btn small" onClick={() => save(templates.filter((x) => x !== t))}>
                Delete
              </button>
            </div>
          ))}
        </details>
        <details>
          <summary>Prompt history · Alt + ↑ / ↓ in chat</summary>
          {history.map((m) => (
            <button
              disabled={busy}
              key={m.id}
              className="chat-result"
              onClick={() => update(m.content)}
            >
              {m.content.slice(0, 180)}
            </button>
          ))}
        </details>
        {files
          .filter((f) => f.type.startsWith("image/"))
          .map((f, i) => (
            <button key={i} className="btn small" onClick={() => setImage(f)}>
              Annotate {f.name}
            </button>
          ))}
        {image && (
          <Annotate
            file={image}
            apply={(f) => {
              replaceFile(image, f);
              setImage(undefined);
            }}
          />
        )}
        {error && (
          <p ref={feedback} role="alert">
            {error}
          </p>
        )}
      </div>
      <div className="modal-actions">
        {discard ? (
          <>
            <span role="alert">Discard draft edits?</span>
            <button ref={keep} className="btn" onClick={() => setDiscard(false)}>
              Keep editing
            </button>
            <button className="btn danger" onClick={close}>
              Discard changes
            </button>
          </>
        ) : (
          <>
            {busy && (
              <button className="btn" onClick={() => abort.current?.abort()}>
                Stop improving
              </button>
            )}
            <button className="btn ghost" onClick={requestClose}>
              Cancel
            </button>
            <button
              className="btn primary"
              disabled={busy}
              onClick={() => {
                const issue = chatInputError(value, files.length);
                if (issue) {
                  setError(issue);
                  return;
                }
                replace(value);
                close();
              }}
            >
              Use draft
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
