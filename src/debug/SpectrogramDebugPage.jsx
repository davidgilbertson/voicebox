import { useEffect, useRef, useState } from "react";
import { captureComparison, drawComparison } from "./spectrogramComparison.js";
import { DebugPage } from "./DebugPage.jsx";

export function SpectrogramDebugPage() {
  const canvas = useRef(null);
  const run = useRef(null);
  const [legacy, setLegacy] = useState(false);
  const [capture, setCapture] = useState(null);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [matchLevel, setMatchLevel] = useState(false);
  const [peak, setPeak] = useState(null);
  useEffect(() => () => run.current?.abort(), []);
  useEffect(() => {
    if (!capture || legacy) return;
    const draw = () => setPeak(drawComparison(canvas.current, capture, matchLevel));
    draw();
    const observer = new ResizeObserver(draw);
    observer.observe(canvas.current);
    return () => observer.disconnect();
  }, [capture, legacy, matchLevel]);

  async function record(reference) {
    const controller = new AbortController();
    run.current = controller;
    setBusy(true);
    setCapture(null);
    setPeak(null);
    setMatchLevel(false);
    setStatus(reference ? "Loading reference…" : "Opening microphone…");
    try {
      const result = await captureComparison(reference, controller.signal, () =>
        setStatus(reference ? "Analysing reference for 5 seconds…" : "Hum now for 5 seconds…"),
      );
      setCapture(result);
      setStatus(reference ? "Reference vocal" : "Your microphone");
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error.message);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (legacy) return <DebugPage />;
  const button = "rounded-lg bg-sky-800 px-3 py-2 font-semibold text-white disabled:opacity-50";
  return (
    <main className="h-[var(--app-height)] overflow-y-auto bg-slate-950 p-3 text-slate-100">
      <section className="mx-auto grid max-w-xl gap-3">
        <a href="/" className="text-sm text-sky-300 underline">
          Main app
        </a>
        <h1 className="text-xl font-semibold">Spectrogram comparison</h1>
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy} onClick={() => record(true)}>
            Show reference
          </button>
          <button className={button} disabled={busy} onClick={() => record(false)}>
            Record 5 seconds
          </button>
        </div>
        <p role="status">
          {status || "Compare the same vocal on both devices, then record a quiet hum."}
        </p>
        {capture && (
          <>
            <canvas ref={canvas} className="h-[38vh] w-full bg-black" />
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={matchLevel}
                onChange={(event) => setMatchLevel(event.target.checked)}
              />{" "}
              Match loudness
            </label>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm tabular-nums">
              <span>Peak brightness {peak?.toFixed(2)} / 1</span>
              <span>Input {capture.inputDb.toFixed(1)} dBFS</span>
              <span>
                Mono vs channel 0{" "}
                {capture.channelDifference === null
                  ? "unavailable"
                  : capture.channelDifference.toFixed(1) + " dB"}
              </span>
            </div>
          </>
        )}
        <button
          disabled={busy}
          onClick={() => setLegacy(true)}
          className="justify-self-start text-sm text-sky-300 underline disabled:opacity-50"
        >
          Other diagnostics
        </button>
      </section>
    </main>
  );
}
