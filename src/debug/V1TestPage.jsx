import { useEffect, useRef, useState } from "react";
import {
  createRecorderAudioSession,
  destroyRecorderAudioSession,
} from "../Recorder/audioSession.js";
import { FFT_SIZE, DISPLAY_PIXELS_PER_SECOND } from "../Recorder/config.js";
import { SpectrogramChartRenderer } from "../Recorder/Spectrogram/spectrogramTools.js";
import { VolumeTestPage } from "./VolumeTestPage.jsx";

export function V1TestPage() {
  const [other, setOther] = useState(false);
  const [status, setStatus] = useState("idle");
  const [error, setError] = useState("");
  const canvas = useRef(null);
  const session = useRef(null);
  const attempt = useRef(0);
  function stop() {
    attempt.current++;
    if (session.current) destroyRecorderAudioSession(session.current);
    session.current = null;
  }
  useEffect(() => stop, []);

  async function start() {
    stop();
    const id = attempt.current;
    setStatus("opening");
    setError("");
    const renderer = new SpectrogramChartRenderer({ minHz: 30, maxHz: 11000, renderScale: 1 });
    renderer.setCanvas(canvas.current);
    const spectrum = new Float32Array(FFT_SIZE / 2);
    let maximum = 0;
    let hops = 0;
    try {
      const opened = await createRecorderAudioSession({
        fftSize: FFT_SIZE,
        displayPixelsPerSecond: DISPLAY_PIXELS_PER_SECOND,
        workletModuleUrl: new URL("../Recorder/worklets/audioWorklet.js", import.meta.url),
        onWorkletMessage: ({ data }) => {
          if (attempt.current !== id || !session.current) return;
          if (data.volume > maximum + 0.1) maximum = data.volume;
          // Track every V1 hop, but fit the complete nine-second test on a phone.
          if (++hops % 3) return;
          const { analyser, sampleRate } = session.current;
          analyser.getFloatFrequencyData(spectrum);
          const gain = 20 * Math.log10(0.25 / 10 ** (maximum / 2.6 - 4));
          for (let i = 0; i < spectrum.length; i++) spectrum[i] += gain;
          renderer.appendColumn(spectrum);
          renderer.draw({ binCount: spectrum.length, sampleRate });
        },
      });
      if (id !== attempt.current) {
        destroyRecorderAudioSession(opened);
        return;
      }
      session.current = opened;
      setStatus("listening");
    } catch (err) {
      if (id === attempt.current) {
        setStatus("idle");
        setError(err.message);
      }
    }
  }
  if (other) return <VolumeTestPage />;
  return (
    <main className="h-[var(--app-height)] overflow-y-auto bg-slate-950 p-3 text-slate-100">
      <section className="mx-auto grid max-w-xl gap-3">
        <a href="/" className="text-sm text-sky-300 underline">
          Main app
        </a>
        <h1 className="text-xl font-semibold">V1 stepped vocal</h1>
        <p>
          Start on the recording device, play the nine-second vocal on the PC, then freeze the
          chart. Each start clears the maximum. The minimum is zero.
        </p>
        <button
          disabled={status === "opening"}
          className="justify-self-start rounded-lg bg-sky-800 px-4 py-2 text-white"
          onClick={
            status === "listening"
              ? () => {
                  stop();
                  setStatus("frozen");
                }
              : start
          }
        >
          {status === "listening"
            ? "Freeze"
            : status === "opening"
              ? "Opening microphone…"
              : status === "frozen"
                ? "Start again"
                : "Start V1"}
        </button>
        {error && <p role="alert">{error}</p>}
        <canvas ref={canvas} className="h-[50vh] w-full bg-black" />
        <button
          disabled={status === "listening" || status === "opening"}
          onClick={() => setOther(true)}
          className="justify-self-start text-sm text-sky-300 underline"
        >
          Other tests
        </button>
      </section>
    </main>
  );
}
