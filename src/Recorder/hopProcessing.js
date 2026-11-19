import { clamp } from "../tools.js";
import { fillPicaWindowSamples, getPicaPitchResult } from "./picaPitch.js";
import { processPitchSample } from "./pitchProcessing.js";

export const SPECTROGRAM_DISPLAY_MAX_DB = -15;

// Keep near-silence from being lifted all the way to the brightest colour.
const MAX_SPECTROGRAM_BOOST_DB = 48;

export function createSpectrogramBuffers(binCount) {
  return {
    spectrumDb: new Float32Array(binCount),
  };
}

export function captureSpectrumForHop({ analyser, spectrogramBuffers, skipNextSpectrumFrame }) {
  if (!analyser) {
    return {
      capturedSpectrum: null,
      nextSkipNextSpectrumFrame: skipNextSpectrumFrame,
      spectrogramBuffers,
    };
  }

  let nextBuffers = spectrogramBuffers;
  if (nextBuffers.spectrumDb.length !== analyser.frequencyBinCount) {
    // FFT size can change across sessions/settings; keep reusable buffers sized to analyser bins.
    nextBuffers = createSpectrogramBuffers(analyser.frequencyBinCount);
  }

  analyser.getFloatFrequencyData(nextBuffers.spectrumDb);
  let peakDb = -Infinity;
  for (let i = 0; i < nextBuffers.spectrumDb.length; i += 1) {
    peakDb = Math.max(peakDb, nextBuffers.spectrumDb[i]);
  }

  if (peakDb === -Infinity) {
    return {
      capturedSpectrum: null,
      nextSkipNextSpectrumFrame: true,
      spectrogramBuffers: nextBuffers,
    };
  }

  if (skipNextSpectrumFrame) {
    return {
      capturedSpectrum: null,
      nextSkipNextSpectrumFrame: false,
      spectrogramBuffers: nextBuffers,
    };
  }

  // A single offset preserves formants and subharmonics relative to the strongest
  // frequency in this FFT window. A louder previous note cannot dim this one.
  const gainDb = Math.min(SPECTROGRAM_DISPLAY_MAX_DB - peakDb, MAX_SPECTROGRAM_BOOST_DB);
  for (let i = 0; i < nextBuffers.spectrumDb.length; i++) nextBuffers.spectrumDb[i] += gainDb;
  return {
    capturedSpectrum: {
      spectrumDb: nextBuffers.spectrumDb,
    },
    nextSkipNextSpectrumFrame: false,
    spectrogramBuffers: nextBuffers,
  };
}

function processHopPitch({
  processingState,
  audioSessionState,
  rawAudioState,
  volume,
  minVolumeThreshold,
  volumeTracking,
  lineStrengthEma,
  autoPauseOnSilence,
  smoothing,
  pitchRange,
}) {
  const minHz = pitchRange.minHz;
  const maxHz = pitchRange.maxHz;

  const maxHeardVolume = volumeTracking.maxHeardVolume;
  const epsilon = 1e-4;
  const usedMinVolume = minVolumeThreshold + epsilon > maxHeardVolume ? 0 : minVolumeThreshold;
  const volumeSpan = maxHeardVolume - usedMinVolume;
  const volumeStrength =
    volumeSpan > epsilon ? clamp((volume - usedMinVolume) / volumeSpan, 0, 1) : 1;

  const meetsMinimumVolume = volume >= minVolumeThreshold;
  let cents = Number.NaN;
  if (
    meetsMinimumVolume &&
    rawAudioState.ring.sampleCount >= audioSessionState.picaWindowSamples.length
  ) {
    fillPicaWindowSamples(rawAudioState.ring, audioSessionState.picaWindowSamples);
    const picaPitchResult = getPicaPitchResult(
      audioSessionState.picaWindowSamples,
      rawAudioState.sampleRate,
      minHz,
      maxHz,
    );
    cents = picaPitchResult.cents;
  }

  let didFrameDataChange = false;
  const smoothedLineStrength = lineStrengthEma + (volumeStrength - lineStrengthEma) * 0.2;
  const nextLineStrengthEma = smoothedLineStrength;
  const pitchWriteResult = processPitchSample(processingState, {
    autoPauseOnSilence,
    smoothing,
    hasSignal: meetsMinimumVolume,
    cents,
    lineStrength: smoothedLineStrength,
  });
  if (pitchWriteResult.steps > 0) {
    didFrameDataChange = true;
  }

  return {
    didFrameDataChange,
    detectedPitchCents: pitchWriteResult.averagedPitchCents,
    nextLineStrengthEma,
    isSilencePaused: pitchWriteResult?.paused ?? processingState.silencePaused,
  };
}

/**
 * Process one audio hop and update processing state.
 * Assumes caller handles manual pause gating.
 */
export function processOneAudioHop({ engineState, hopState }) {
  const {
    pitchRange,
    volume,
    minVolumeThreshold,
    volumeTracking,
    lineStrengthEma,
    autoPauseOnSilence,
    smoothing,
    skipNextSpectrumFrame,
  } = engineState;
  const {
    audioSessionState,
    rawAudioState,
    processingState,
    spectrogramBuffers,
    highResSpectrogramBuffers,
  } = hopState;
  const highResAnalyser = audioSessionState.highResAnalyser;
  // Pitch uses raw samples, so only read the analyser needed for the spectrogram.
  const captureResult = captureSpectrumForHop({
    analyser: highResAnalyser ?? audioSessionState.analyser,
    spectrogramBuffers: highResAnalyser ? highResSpectrogramBuffers : spectrogramBuffers,
    skipNextSpectrumFrame,
  });
  const spectrumDb = captureResult.capturedSpectrum?.spectrumDb ?? null;
  const nextSkipNextSpectrumFrame = captureResult.nextSkipNextSpectrumFrame;
  const nextSpectrogramBuffers = highResAnalyser
    ? spectrogramBuffers
    : captureResult.spectrogramBuffers;
  const nextHighResSpectrogramBuffers = highResAnalyser
    ? captureResult.spectrogramBuffers
    : highResSpectrogramBuffers;

  if (!spectrumDb) {
    return {
      didFrameDataChange: false,
      detectedPitchCents: Number.NaN,
      nextSkipNextSpectrumFrame,
      nextLineStrengthEma: lineStrengthEma,
      shouldPersistMaxVolume: false,
      spectrumDb: null,
      spectrogramBuffers: nextSpectrogramBuffers,
      highResSpectrogramBuffers: nextHighResSpectrogramBuffers,
    };
  }

  const shouldPersistMaxVolume = volume > volumeTracking.maxHeardVolume + 0.1;
  if (shouldPersistMaxVolume) volumeTracking.maxHeardVolume = volume;

  const pitchResult = processHopPitch({
    pitchRange,
    volume,
    minVolumeThreshold,
    volumeTracking,
    lineStrengthEma,
    autoPauseOnSilence,
    smoothing,
    processingState,
    audioSessionState,
    rawAudioState,
  });
  const nextSpectrumDb = pitchResult.isSilencePaused ? null : spectrumDb;
  const didFrameDataChange = pitchResult.didFrameDataChange || Boolean(nextSpectrumDb);
  return {
    didFrameDataChange,
    nextSkipNextSpectrumFrame,
    detectedPitchCents: pitchResult.detectedPitchCents,
    nextLineStrengthEma: pitchResult.nextLineStrengthEma,
    shouldPersistMaxVolume,
    spectrumDb: nextSpectrumDb,
    spectrogramBuffers: nextSpectrogramBuffers,
    highResSpectrogramBuffers: nextHighResSpectrogramBuffers,
  };
}
