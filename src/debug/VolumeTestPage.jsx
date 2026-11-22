import { useEffect, useRef, useState } from "react";
import { createBaseMicrophoneSession, destroyMicrophoneSession } from "../Recorder/audioSession.js";
import { SpectrogramDebugPage } from "./SpectrogramDebugPage.jsx";

const steps = [0.1, 0.25, 0.5, 0.75, 1, 0.5, 0.1];

async function playTest() {
  const context = new AudioContext();
  try {
    await context.resume();
    const start = context.currentTime + 0.1;
    function tone(frequency, level, offset, duration) {
      const oscillator = context.createOscillator();
      const gain = context.createGain();
      oscillator.frequency.value = frequency;
      oscillator.connect(gain).connect(context.destination);
      const time = start + offset;
      gain.gain.setValueAtTime(0, time);
      gain.gain.linearRampToValueAtTime(level * 0.4, time + 0.02);
      gain.gain.setValueAtTime(level * 0.4, time + duration - 0.02);
      gain.gain.linearRampToValueAtTime(0, time + duration);
      oscillator.start(time);
      oscillator.stop(time + duration);
      return oscillator;
    }
    tone(1200, 0.5, 0, 0.7);
    let last;
    steps.forEach((level, i) => {
      last = tone(400, level, 1 + i, 1);
    });
    await new Promise((resolve) => {
      last.onended = resolve;
    });
  } finally {
    await context.close();
  }
}

async function measure(signal, report) {
  const session = await createBaseMicrophoneSession({ fftSize: 2048 });
  try {
    const { analyser, context } = session;
    const bins = new Float32Array(analyser.frequencyBinCount);
    const at = (hz) => bins[Math.round((hz * analyser.fftSize) / context.sampleRate)];
    let markerPeak = -Infinity;
    let markerFrames = 0;
    let start;
    const readings = steps.map(() => []);
    report("Ready. Press Play test on the computer.");
    const deadline = performance.now() + 90000;
    while (performance.now() < deadline) {
      signal.throwIfAborted();
      analyser.getFloatFrequencyData(bins);
      if (start === undefined) {
        // Match the sustained starting beep against its neighbouring frequencies.
        if (markerFrames >= 4 && at(1200) < markerPeak - 15) {
          start = context.currentTime + 0.27;
          report("Measuring…");
        } else if (at(1200) > Math.max(-100, at(950) + 15, at(1450) + 15, at(400) + 10)) {
          markerPeak = Math.max(markerPeak, at(1200));
          markerFrames++;
        } else {
          markerFrames = 0;
          markerPeak = -Infinity;
        }
      } else {
        const elapsed = context.currentTime - start;
        if (elapsed >= steps.length) break;
        const index = Math.floor(elapsed);
        if (index >= 0 && elapsed - index > 0.25 && elapsed - index < 0.8)
          readings[index].push(10 ** (at(400) / 20));
      }
      await new Promise((resolve) => setTimeout(resolve, 30));
    }
    if (readings.some((values) => values.length < 4))
      throw Error("Incomplete test. Listen again, then replay the tone.");
    const levels = readings.map(
      (values) => values.sort((a, b) => a - b)[Math.floor(values.length / 2)],
    );
    const full = levels[steps.indexOf(1)];
    if (!full) throw Error("Test tone was silent.");
    return levels.map((value) => value / full);
  } finally {
    destroyMicrophoneSession(session);
  }
}

export function VolumeTestPage() {
  const [other, setOther] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [levels, setLevels] = useState(null);
  const run = useRef(null);
  useEffect(() => () => run.current?.abort(), []);
  async function test(listen) {
    const controller = new AbortController();
    run.current = controller;
    setBusy(true);
    setLevels(null);
    try {
      if (listen) {
        setStatus("Opening microphone…");
        setLevels(await measure(controller.signal, setStatus));
        setStatus("");
      } else {
        setStatus("Playing test…");
        await playTest();
        setStatus("Playback complete.");
      }
    } catch (e) {
      setStatus(controller.signal.aborted ? "" : e.message);
    } finally {
      run.current = null;
      setBusy(false);
    }
  }
  if (other) return <SpectrogramDebugPage />;
  const button = "rounded-lg bg-sky-800 px-3 py-2 text-white disabled:opacity-50";
  return (
    <main className="h-[var(--app-height)] overflow-y-auto bg-slate-950 p-4 text-slate-100">
      <section className="mx-auto grid max-w-md gap-3">
        <a href="/" className="text-sm text-sky-300 underline">
          Main app
        </a>
        <h1 className="text-xl font-semibold">Does half strength record as half?</h1>
        <p>
          Tap Listen on each recording device, then Play test on the computer. Keep the microphone
          position and speaker volume fixed.
        </p>
        <div className="flex gap-2">
          <button className={button} disabled={busy} onClick={() => test(true)}>
            Listen
          </button>
          <button className={button} disabled={busy} onClick={() => test(false)}>
            Play test
          </button>
          {busy && status.includes("Ready") && (
            <button onClick={() => run.current?.abort()}>Cancel</button>
          )}
        </div>
        <p role="status">{status}</p>
        {levels && (
          <>
            <p>
              Each device’s full-strength tone counts as 1. Matching bar lengths mean the recorded
              strength followed the speaker.
            </p>
            <div className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-2 text-sm tabular-nums">
              <b>Played</b>
              <span />
              <b>Recorded</b>
              {steps.map((level, i) => (
                <div key={i} className="contents">
                  <span>{level.toFixed(2)}</span>
                  <div className="grid gap-0.5">
                    <div
                      className="h-2 bg-slate-400"
                      style={{ width: (100 * level) / Math.max(1, ...levels) + "%" }}
                    />
                    <div
                      className="h-2 bg-sky-400"
                      style={{ width: (100 * levels[i]) / Math.max(1, ...levels) + "%" }}
                    />
                  </div>
                  <span>{levels[i].toFixed(2)}</span>
                </div>
              ))}
            </div>
          </>
        )}
        <button
          className="justify-self-start text-sm text-sky-300 underline"
          disabled={busy}
          onClick={() => setOther(true)}
        >
          Fixed replay and other diagnostics
        </button>
      </section>
    </main>
  );
}
