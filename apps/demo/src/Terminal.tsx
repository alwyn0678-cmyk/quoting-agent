import { useEffect, useMemo, useRef, useState } from "react";
import type { TerminalRecording } from "./data/types";
import { Icon } from "./icons";
import { setupCommands } from "./site";
import { useAutoplay } from "./motion";
import { LINE_MS, TYPE_MS, copyText, terminalScript, typeTick, typedAll, type TermLine, type TypeState } from "./term-script";

/** How an output line is set: the CLI's own structure, coloured; the text is never changed. */
function tone(text: string): string {
  if (text.startsWith("DEMO MODE")) return "t-ok";
  if (text.startsWith("===")) return "t-head";
  if (/^\[option \d+\]/.test(text)) return "t-option";
  if (/^\s*Total:/.test(text)) return "t-total";
  if (text.startsWith("[")) return "t-meta";
  return "";
}

function Command({ text }: { text: string }) {
  // Environment settings, the npm script, and the fixture path, as a shell would colour them.
  const parts = text.split(/(\s+|\\\n\s*)/);
  return (
    <>
      {parts.map((p, i) => (
        <span key={i} className={/^[A-Z_]+=/.test(p) ? "t-env" : /\.json$/.test(p) ? "t-path" : /^(npm|git|cd)$/.test(p) ? "t-bin" : undefined}>
          {p}
        </span>
      ))}
    </>
  );
}

/**
 * "Run it yourself": the setup commands and one recorded CLI run (public/data/terminal, captured by
 * `npm run demo:data`), typed out once when it comes into view. The final frame — every line — is the
 * default, and what reduced motion shows. The copy button copies the commands, runnable as pasted.
 */
export function Terminal({ rec }: { rec: TerminalRecording }) {
  const setup = setupCommands();
  const script = useMemo(() => terminalScript(setup, rec), [rec]); // eslint-disable-line react-hooks/exhaustive-deps
  const [s, setS] = useState<TypeState>(() => typedAll(script));
  const [playing, setPlaying] = useState(false);
  const [copied, setCopied] = useState(false);
  const frame = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const touched = useRef(false);
  const play = () => {
    setS({ line: 0, chars: 0 });
    setPlaying(true);
  };
  useAutoplay(frame, 0.45, play, () => touched.current, 150);
  useEffect(() => {
    if (!playing) return;
    if (s.line >= script.length) {
      setPlaying(false);
      return;
    }
    const t = window.setTimeout(() => setS((x) => typeTick(x, script)), script[s.line]!.kind === "cmd" ? TYPE_MS : LINE_MS);
    return () => window.clearTimeout(t);
  }, [playing, s, script]);
  // While it types, keep the newest line in view.
  useEffect(() => {
    if (playing && body.current) body.current.scrollTop = body.current.scrollHeight;
  }, [s, playing]);
  // "Copied" shows for a moment; a second copy restarts it, and leaving the page clears it.
  const copiedTimer = useRef(0);
  useEffect(() => () => window.clearTimeout(copiedTimer.current), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(copyText(setup, rec));
      setCopied(true);
      window.clearTimeout(copiedTimer.current);
      copiedTimer.current = window.setTimeout(() => setCopied(false), 1800);
    } catch {
      /* no clipboard: the commands stay selectable */
    }
  };
  const shown: (TermLine & { partial?: boolean })[] = script.slice(0, s.line);
  const cur = script[s.line];
  if (cur && playing) shown.push(cur.kind === "cmd" ? { ...cur, text: cur.text.slice(0, s.chars), partial: true } : cur);
  return (
    <div className="term" ref={frame}>
      <div className="term-bar">
        <span className="term-lights" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
        <span className="term-title mono">quoting-agent — zsh</span>
        <span className="term-actions">
          <button
            type="button"
            className="term-btn"
            onClick={() => {
              touched.current = true;
              play();
            }}
            aria-label="Type the run out again"
          >
            <Icon name="repeat" size={14} />
          </button>
          <button type="button" className="term-btn term-copy" onClick={copy} aria-label="Copy the commands">
            <Icon name={copied ? "check" : "copy"} size={14} />
            <span aria-hidden="true">{copied ? "Copied" : "Copy"}</span>
          </button>
        </span>
      </div>
      <div className="term-body" ref={body} tabIndex={0} role="region" aria-label={`Terminal: the recorded run of ${rec.fixture}`} data-playing={playing ? "true" : "false"}>
        {shown.map((l, i) =>
          l.kind === "cmd" ? (
            <p key={i} className="term-line term-cmd">
              <span className="t-prompt" aria-hidden="true">
                ❯
              </span>
              <span>
                <Command text={l.text} />
                {l.partial ? <span className="t-caret" aria-hidden="true" /> : null}
              </span>
            </p>
          ) : (
            <p key={i} className={`term-line term-out ${tone(l.text)}`}>
              {l.text || " "}
            </p>
          ),
        )}
        {!playing ? (
          <p className="term-line term-cmd">
            <span className="t-prompt" aria-hidden="true">
              ❯
            </span>
            <span className="t-caret t-idle" aria-hidden="true" />
          </p>
        ) : null}
      </div>
      <span className="sr-only" aria-live="polite">
        {copied ? "The commands are copied." : ""}
      </span>
    </div>
  );
}
