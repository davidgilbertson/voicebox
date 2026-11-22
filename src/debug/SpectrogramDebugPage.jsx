import { useEffect, useRef, useState } from "react";
import { clamp, getColorPalette } from "../tools.js";
import { DebugPage } from "./DebugPage.jsx";

const WIDTH = 375;
const HEIGHT = 384;
// Five seconds from the public 24 kHz spectrogram-reference.wav. Each 75 Hz frame stores
// hop volume followed by adjacent 4096-point Blackman FFT bins per row, in hundredths.
function renderReplay(canvas, data, inputDb, minimum, maximum) {
  const ctx = canvas.getContext("2d");
  const image = ctx.createImageData(WIDTH, HEIGHT);
  const palette = getColorPalette();
  const gainDb = inputDb + 20 * Math.log10(0.25 / 10 ** (maximum / 2.6 - 4));
  const mix = Array.from(
    { length: HEIGHT },
    (_, y) => ((11000 * (30 / 11000) ** (y / (HEIGHT - 1))) / (12000 / 2047)) % 1,
  );
  let quietFrames = 0;
  let hash = 2166136261;
  for (let x = 0; x < WIDTH; x++) {
    let i = x * (1 + 2 * HEIGHT);
    quietFrames =
      clamp(data[i++] / 100 + (inputDb * 2.6) / 20, 0, 10) < minimum ? quietFrames + 1 : 0;
    for (let y = 0; y < HEIGHT; y++) {
      const low = clamp((data[i++] / 100 + gainDb + 100) / 85, 0, 1);
      const high = clamp((data[i++] / 100 + gainDb + 100) / 85, 0, 1);
      // Leave gated time black to keep comparisons aligned.
      const index = quietFrames >= 23 ? 0 : Math.round(255 * (low + (high - low) * mix[y]));
      const pixel = 4 * (y * WIDTH + x);
      image.data.set(palette.subarray(index * 3, index * 3 + 3), pixel);
      image.data[pixel + 3] = 255;
      hash = Math.imul(hash ^ index, 16777619);
    }
  }
  ctx.putImageData(image, 0, 0);
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function SpectrogramDebugPage() {
  const [legacy, setLegacy] = useState(false);
  const [inputDb, setInputDb] = useState(0);
  const [minimum, setMinimum] = useState(2);
  const [maximum, setMaximum] = useState(8);
  const [frames, setFrames] = useState(null);
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const canvas = useRef(null);
  useEffect(() => {
    fetch("/comparison-reference.bin")
      .then(async (response) => {
        if (!response.ok) throw Error("Could not load the reference vocal.");
        const data = new Int16Array(await response.arrayBuffer());
        if (data.length !== WIDTH * (1 + HEIGHT * 2)) throw Error("Incomplete reference vocal.");
        setFrames(data);
      })
      .catch((e) => setError(e.message));
  }, []);
  useEffect(() => {
    if (frames && !legacy) setCode(renderReplay(canvas.current, frames, inputDb, minimum, maximum));
  }, [frames, legacy, inputDb, minimum, maximum]);
  if (legacy) return <DebugPage />;
  return (
    <main className="h-[var(--app-height)] overflow-y-auto bg-slate-950 p-3 text-slate-100">
      <section className="mx-auto grid max-w-md gap-2">
        <a href="/" className="text-sm text-sky-300 underline">
          Main app
        </a>
        <h1 className="text-xl font-semibold">Fixed spectrogram replay</h1>
        <p className="text-sm">
          Compare this five-second vocal on both screens with matching settings and image codes.
        </p>
        <label className="grid">
          Simulated input level · {inputDb} dB
          <input
            type="range"
            min="-30"
            max="12"
            step="1"
            value={inputDb}
            onChange={(e) => setInputDb(Number(e.target.value))}
          />
        </label>
        <canvas
          ref={canvas}
          width={WIDTH}
          height={HEIGHT}
          className="w-[300px] max-w-full bg-black [image-rendering:pixelated]"
        />
        <div className="text-sm tabular-nums">
          {error || (code ? "Image code " + code : "Loading recording…")}
        </div>
        <label className="grid">
          Minimum volume (gate) · {minimum.toFixed(1)}
          <input
            type="range"
            min="0"
            max="10"
            step="0.1"
            value={minimum}
            onChange={(e) => setMinimum(Number(e.target.value))}
          />
        </label>
        <label className="grid">
          Maximum volume (fixed gain reference) · {maximum.toFixed(1)}
          <input
            type="range"
            min="0"
            max="10"
            step="0.1"
            value={maximum}
            onChange={(e) => setMaximum(Number(e.target.value))}
          />
        </label>
        <button
          className="justify-self-start text-sm text-sky-300 underline"
          onClick={() => setLegacy(true)}
        >
          Other diagnostics
        </button>
      </section>
    </main>
  );
}
