import { createBaseMicrophoneSession, destroyMicrophoneSession } from "../Recorder/audioSession.js";
import { FFT_SIZE } from "../Recorder/config.js";
import { SpectrogramChartRenderer } from "../Recorder/Spectrogram/spectrogramTools.js";

function energy(analyser, samples) {
  analyser.getFloatTimeDomainData(samples);
  let sum = 0;
  for (const value of samples) sum += value * value;
  return sum;
}

export async function captureComparison(reference, signal, onReady) {
  let session = {};
  try {
    if (reference) {
      const context = new AudioContext({ sampleRate: 48000 });
      session.context = context;
      await context.resume();
      const response = await fetch("/spectrogram-reference.wav", { signal });
      if (!response.ok) throw new Error("Could not load the reference recording.");
      const source = context.createBufferSource();
      source.buffer = await context.decodeAudioData(await response.arrayBuffer());
      const analyser = context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser);
      Object.assign(session, { source, analyser });
    } else {
      session = await createBaseMicrophoneSession({ fftSize: FFT_SIZE });
    }
    signal.throwIfAborted();
    const { context, source, analyser } = session;
    // Compare the original downmix with the channel actually used for the chart.
    const mix = context.createAnalyser();
    mix.fftSize = FFT_SIZE;
    source.connect(mix);
    // Keep both analysers in the rendered graph without playing the mic or the reference.
    const mute = context.createGain();
    mute.gain.value = 0;
    analyser.connect(mute);
    mix.connect(mute);
    mute.connect(context.destination);

    const samples = new Float32Array(FFT_SIZE);
    const frames = [];
    let channelEnergy = 0;
    let mixEnergy = 0;
    const start = context.currentTime;
    if (reference) source.start(start);
    onReady();
    // Sample at display cadence. Store timestamps so a slow device still plots five seconds.
    while (context.currentTime - start < 5) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      signal.throwIfAborted();
      if (context.state !== "running")
        throw new Error("Audio was interrupted. Run the test again.");
      const time = context.currentTime - start;
      const spectrum = new Float32Array(analyser.frequencyBinCount);
      analyser.getFloatFrequencyData(spectrum);
      frames.push({ time, spectrum });
      channelEnergy += energy(analyser, samples);
      mixEnergy += energy(mix, samples);
    }
    return {
      frames,
      sampleRate: context.sampleRate,
      inputDb: 10 * Math.log10(channelEnergy / (frames.length * FFT_SIZE)),
      channelDifference: channelEnergy ? 10 * Math.log10(mixEnergy / channelEnergy) : null,
    };
  } finally {
    destroyMicrophoneSession(session);
  }
}

export function drawComparison(canvas, capture, matchLevel) {
  const renderer = new SpectrogramChartRenderer({ minHz: 30, maxHz: 11000, renderScale: 1 });
  renderer.setCanvas(canvas);
  // Match the chart input's RMS to -24 dBFS; keep the captured data untouched.
  const gain = matchLevel && Number.isFinite(capture.inputDb) ? -24 - capture.inputDb : 0;
  const columns = capture.frames.map(({ spectrum }) => spectrum.map((value) => value + gain));
  let frame = 0;
  for (let x = 0; x < canvas.clientWidth; x++) {
    const time = (5 * (x + 0.5)) / canvas.clientWidth;
    while (frame + 1 < columns.length && capture.frames[frame + 1].time <= time) frame++;
    renderer.appendColumn(columns[frame]);
  }
  renderer.draw({ sampleRate: capture.sampleRate, binCount: columns[0].length });

  // Read the actual chart pixels before labels. A white frequency label would swamp the result.
  const plot = renderer.renderCanvas;
  const pixels = plot.getContext("2d").getImageData(0, 0, plot.width, plot.height).data;
  const palette = renderer.palette;
  const indices = new Map();
  for (let i = 0; i < 256; i++) {
    indices.set((palette[i * 3] << 16) | (palette[i * 3 + 1] << 8) | palette[i * 3 + 2], i);
  }
  let peak = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const rgb = (pixels[i] << 16) | (pixels[i + 1] << 8) | pixels[i + 2];
    peak = Math.max(peak, indices.get(rgb) ?? 0);
  }
  return peak / 255;
}
