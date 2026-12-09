import {
  DISPLAY_PIXELS_PER_SECOND,
  FFT_SIZE,
  SILENCE_PAUSE_THRESHOLD_MS,
  SPECTROGRAM_BIN_COUNT,
  readMaxVolume,
  writeMaxVolume,
} from "./config.js";
import { createPitchProcessingState, resizePitchProcessingState } from "./pitchProcessing.js";
import { createSpectrogramBuffers, processOneAudioHop } from "./hopProcessing.js";
import { createRecorderAudioSession, destroyRecorderAudioSession } from "./audioSession.js";
import { calibrateMinVolumeThreshold as runVolumeCalibration } from "./micCalibration.js";
import { subscribeToForegroundChanges } from "../foreground.js";
import { midiToNoteName, noteNameToCents, noteNameToHz } from "../pitchScale.js";
import { clamp } from "../tools.js";
import { PitchChartRenderer } from "./Pitch/pitchTools.js";
import { SpectrogramChartRenderer } from "./Spectrogram/spectrogramTools.js";
import { VibratoChartRenderer } from "./Vibrato/vibratoTools.js";
import { queryMicrophonePermissionState } from "../permissions.js";
import {
  appendRawAudioSamples,
  createRawAudioState,
  createWavBlob,
  readRawAudioSamples,
  resetRawAudioState,
} from "./rawAudio.js";
import { getPicaWindowSampleCount } from "./picaPitch.js";
import { RingBuffer } from "./ringBuffer.js";
import { createChartCaptureFile } from "./chartCapture.js";

const VIBRATO_RATE_SMOOTHING_TIME_MS = 630;
const RAW_AUDIO_SAVE_PICKER_ID = "voicebox-raw-audio";
let recordingEngineSingleton = null;

function getChartSeconds(chartWidthPx) {
  return clamp(chartWidthPx / DISPLAY_PIXELS_PER_SECOND, 1 / DISPLAY_PIXELS_PER_SECOND, Infinity);
}

function getCapturedSeconds(rawAudioState) {
  if (!(rawAudioState.sampleRate > 0)) return 0;
  return rawAudioState.ring.sampleCount / rawAudioState.sampleRate;
}

function createRawAudioExportFile(rawAudioState, date = new Date()) {
  const samples = readRawAudioSamples(rawAudioState);
  const blob = createWavBlob(samples, rawAudioState.sampleRate);
  const seconds = Math.max(1, Math.ceil(getCapturedSeconds(rawAudioState)));
  const timestamp =
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}-` +
    `${String(date.getHours()).padStart(2, "0")}${String(date.getMinutes()).padStart(2, "0")}`;
  return new File([blob], `voicebox-last-${seconds}-seconds-${timestamp}.wav`, {
    type: blob.type,
  });
}

function createPicaWindowSamples(sampleRate, minHz) {
  return new Float32Array(getPicaWindowSampleCount(sampleRate, minHz));
}

function setStreamListeningEnabled(stream, enabled) {
  if (!stream) return;
  const tracks =
    typeof stream.getAudioTracks === "function"
      ? stream.getAudioTracks()
      : typeof stream.getTracks === "function"
        ? stream.getTracks()
        : [];
  for (const track of tracks) {
    track.enabled = enabled;
  }
}

export class RecordingEngine {
  constructor(config) {
    this.listeners = new Set();
    this.detectedNoteListeners = new Set();
    this.detectedNote = null;

    this.containerRef = null;
    const renderScale = config.halfResolutionCanvas ? 0.5 : 1;
    this.chartRenderers = {
      pitch: new PitchChartRenderer({
        minCents: noteNameToCents(config.pitchMinNote),
        maxCents: noteNameToCents(config.pitchMaxNote),
        lineColorMode: config.pitchLineColorMode,
        renderScale,
      }),
      vibrato: new VibratoChartRenderer({
        lineColorMode: config.pitchLineColorMode,
        renderScale,
      }),
      spectrogram: new SpectrogramChartRenderer({
        minHz: config.spectrogramMinHz,
        maxHz: config.spectrogramMaxHz,
        renderScale,
      }),
    };
    this.resizeObserver = null;
    const initialMaxVolume = readMaxVolume();

    this.state = {
      ui: {
        isAudioRunning: false,
        error: "",
        hasRejectedMicPermission: false,
        hasEverRun: false,
        isWantedRunning: true,
        isResolvingInitialMicPermission: true,
        vibratoRate: null,
        isSharingRawAudio: false,
        rawAudioShareError: "",
      },
      isStarting: false,
      startAttempt: 0,
      isForeground: config.isForeground,
      keepRunningInBackground: config.keepRunningInBackground,
      activeView: config.activeView,
      autoPauseOnSilence: config.autoPauseOnSilence,
      runAt30Fps: config.runAt30Fps,
      highResSpectrogram: config.highResSpectrogram,
      smoothing: config.smoothing,
      pitchRange: {
        minHz: noteNameToHz(config.pitchMinNote),
        maxHz: noteNameToHz(config.pitchMaxNote),
        minCents: noteNameToCents(config.pitchMinNote),
        maxCents: noteNameToCents(config.pitchMaxNote),
      },
      chartWidthPx: Math.max(1, Math.floor(window.innerWidth)),
      hopSize: Math.round(48_000 / DISPLAY_PIXELS_PER_SECOND),
      volume: 0,
      minVolumeThreshold: config.minVolumeThreshold,
      lineStrengthEma: 0,
      skipNextSpectrumFrame: false,
      frameDirty: false,
      forceRedraw: true,
    };

    this.renderState = {
      rafId: 0,
      lastFrameMs: 0,
      displayedVibratoRate: null,
      lastVibratoRateUpdateMs: null,
      lastKnownVibratoRate: null,
    };

    this.audioSessionState = {
      context: null,
      analyser: null,
      highResAnalyser: null,
      source: null,
      stream: null,
      captureNode: null,
      silentOutputGain: null,
      picaWindowSamples: createPicaWindowSamples(48_000, noteNameToHz(config.pitchMinNote)),
      sampleRate: 48000,
    };
    this.pitchProcessingState = createPitchProcessingState({
      columnRateHz: DISPLAY_PIXELS_PER_SECOND,
      seconds: getChartSeconds(this.state.chartWidthPx),
      silencePauseStepThreshold: Math.round(
        (SILENCE_PAUSE_THRESHOLD_MS / 1000) * DISPLAY_PIXELS_PER_SECOND,
      ),
    });
    this.spectrogramBuffers = createSpectrogramBuffers(SPECTROGRAM_BIN_COUNT);
    this.highResSpectrogramBuffers = null;
    this.volumeTracking = {
      maxHeardVolume: initialMaxVolume,
    };
    this.rawAudioState = createRawAudioState({
      sampleRate: this.audioSessionState.sampleRate,
      seconds: getChartSeconds(this.state.chartWidthPx),
    });
    // Analysis must keep receiving fresh samples during silence auto-pause, while
    // the exported recording must stop advancing along with the visible chart.
    this.pitchAudioState = {
      sampleRate: this.audioSessionState.sampleRate,
      ring: new RingBuffer(this.audioSessionState.picaWindowSamples.length),
    };
    this.pendingAudioRestart = false;
    this.foregroundRecovery = null;
    this.unsubscribeForeground = subscribeToForegroundChanges(this.onForegroundChange);

    this.ensureRenderLoop();
  }

  onForegroundChange = (isForeground) => {
    const wasForeground = this.state.isForeground;
    this.state.isForeground = isForeground;
    this.syncAudioState();
    if (!isForeground) {
      clearTimeout(this.foregroundRecovery?.timer);
      this.foregroundRecovery = null;
    } else if (!wasForeground && this.state.ui.isAudioRunning) {
      this.recoverAudioAfterForeground();
    }
  };

  recoverAudioAfterForeground = () => {
    const { context, stream } = this.audioSessionState;
    // Ended tracks cannot recover, so there is no reason to wait for samples.
    if (stream.getAudioTracks().some((track) => track.readyState === "ended")) {
      this.restartAudio();
      return;
    }
    const recovery = { receivedAudio: false, timer: null };
    this.foregroundRecovery = recovery;

    if (context.state === "suspended" || context.state === "interrupted") {
      // Do not await resume: Safari can leave its promise pending after sleep.
      context.resume().catch((error) => console.warn("Unable to resume microphone audio", error));
    }

    // Allow about 22 normal audio hops for natural recovery without a long wait
    // after wake. This is a UX grace period, not a browser-mandated delay.
    // Worklet messages arrive even during silence, unlike pitch/chart updates.
    recovery.timer = setTimeout(() => {
      this.foregroundRecovery = null;
      const tracks = stream.getAudioTracks();
      if (
        !recovery.receivedAudio ||
        tracks.some((track) => track.readyState === "ended" || track.muted)
      ) {
        console.info("Restarting microphone after foreground recovery", {
          contextState: context.state,
          receivedAudio: recovery.receivedAudio,
          tracks: tracks.map((track) => ({ readyState: track.readyState, muted: track.muted })),
        });
        this.restartAudio();
      }
    }, 300);
  };

  setUi = (nextPartial) => {
    this.state.ui = { ...this.state.ui, ...nextPartial };
    for (const listener of this.listeners) {
      listener(this.state.ui);
    }
  };

  processCurrentAudioHop = (samples) => {
    if (!this.state.ui.isWantedRunning) return;
    const result = processOneAudioHop({
      engineState: {
        pitchRange: this.state.pitchRange,
        volume: this.state.volume,
        minVolumeThreshold: this.state.minVolumeThreshold,
        volumeTracking: this.volumeTracking,
        lineStrengthEma: this.state.lineStrengthEma,
        autoPauseOnSilence: this.state.autoPauseOnSilence,
        smoothing: this.state.smoothing,
        skipNextSpectrumFrame: this.state.skipNextSpectrumFrame,
      },
      hopState: {
        audioSessionState: this.audioSessionState,
        rawAudioState: this.pitchAudioState,
        processingState: this.pitchProcessingState,
        spectrogramBuffers: this.spectrogramBuffers,
        highResSpectrogramBuffers: this.highResSpectrogramBuffers,
      },
    });
    this.setDetectedPitch(result.detectedPitchCents);
    this.state.skipNextSpectrumFrame = result.nextSkipNextSpectrumFrame;
    this.state.lineStrengthEma = result.nextLineStrengthEma;
    this.spectrogramBuffers = result.spectrogramBuffers;
    this.highResSpectrogramBuffers = result.highResSpectrogramBuffers;
    if (result.shouldPersistMaxVolume) {
      writeMaxVolume(this.state.volume);
    }
    if (result.spectrumDb) {
      this.chartRenderers.spectrogram.appendColumn(result.spectrumDb);
    }
    if (result.didFrameDataChange) {
      appendRawAudioSamples(this.rawAudioState, samples);
      this.state.frameDirty = true;
    }
  };

  startAudio = async () => {
    if (this.state.ui.isAudioRunning || this.state.isStarting) return;
    this.state.isStarting = true;
    // If settings change WHILE audio is starting, we'll set this back to true and need to start again
    this.pendingAudioRestart = false;
    const startAttempt = ++this.state.startAttempt;
    this.setUi({ error: "" });
    try {
      const session = await createRecorderAudioSession({
        fftSize: FFT_SIZE,
        highResSpectrogram: this.state.highResSpectrogram,
        displayPixelsPerSecond: DISPLAY_PIXELS_PER_SECOND,
        workletModuleUrl: new URL("./worklets/audioWorklet.js", import.meta.url),
        onWorkletMessage: (event) => {
          if (!this.state.ui.isWantedRunning) return;
          if (this.foregroundRecovery) this.foregroundRecovery.receivedAudio = true;
          const sampleCount = Number(event.data.sampleCount);
          this.state.volume = Number(event.data.volume) || 0;
          appendRawAudioSamples(this.pitchAudioState, event.data.samples);
          if (!Number.isFinite(sampleCount) || sampleCount !== this.state.hopSize) {
            console.error("something has gone very wrong this should not be possible", {
              sampleCount,
              expectedHopSize: this.state.hopSize,
            });
          }
          this.processCurrentAudioHop(event.data.samples);
        },
      });
      if (startAttempt !== this.state.startAttempt || this.pendingAudioRestart) {
        destroyRecorderAudioSession(session);
        return;
      }

      this.state.hopSize = session.hopSize;
      this.audioSessionState.context = session.context;
      this.audioSessionState.source = session.source;
      this.audioSessionState.stream = session.stream;
      this.audioSessionState.captureNode = session.captureNode;
      this.audioSessionState.analyser = session.analyser;
      this.audioSessionState.highResAnalyser = session.highResAnalyser;
      this.audioSessionState.silentOutputGain = session.silentOutputGain;
      this.audioSessionState.sampleRate = session.sampleRate;
      this.audioSessionState.picaWindowSamples = createPicaWindowSamples(
        session.sampleRate,
        this.state.pitchRange.minHz,
      );
      this.pitchAudioState = {
        sampleRate: session.sampleRate,
        ring: new RingBuffer(this.audioSessionState.picaWindowSamples.length),
      };
      resetRawAudioState(this.rawAudioState, {
        sampleRate: session.sampleRate,
        seconds: getChartSeconds(this.state.chartWidthPx),
      });

      setStreamListeningEnabled(session.stream, this.state.ui.isWantedRunning);
      this.spectrogramBuffers = createSpectrogramBuffers(session.analyser.frequencyBinCount);
      this.highResSpectrogramBuffers = session.highResAnalyser
        ? createSpectrogramBuffers(session.highResAnalyser.frequencyBinCount)
        : null;
      this.state.forceRedraw = true;
      this.setUi({
        isAudioRunning: true,
        hasRejectedMicPermission: false,
        hasEverRun: true,
      });
    } catch (error) {
      if (startAttempt !== this.state.startAttempt) {
        return;
      }
      const isPermissionRejected =
        error?.name === "NotAllowedError" || error?.name === "PermissionDeniedError";
      this.setUi({
        isWantedRunning: false,
        hasRejectedMicPermission: isPermissionRejected || this.state.ui.hasRejectedMicPermission,
        error: error?.message || "Microphone access failed.",
      });
    } finally {
      this.state.isStarting = false;
      if (this.pendingAudioRestart) {
        this.syncAudioState();
      }
    }
  };

  calibrateMinVolumeThreshold = async ({ settleMs = 100, captureMs = 1000 } = {}) => {
    if (this.state.isStarting) {
      throw new Error("Microphone is still starting.");
    }
    if (!this.state.ui.isAudioRunning) {
      this.setWantsToRun(true);
      await this.startAudio();
    }
    if (!this.state.ui.isAudioRunning) {
      throw new Error("Microphone is not running.");
    }

    // We reuse the live analyser when recorder audio is already active so calibration does not need
    // a second temporary mic context on top of the existing one.
    return runVolumeCalibration({
      settleMs,
      captureMs,
    });
  };

  resetMaxVolume = () => {
    this.volumeTracking.maxHeardVolume = this.state.minVolumeThreshold;
    writeMaxVolume(this.volumeTracking.maxHeardVolume);
    this.state.forceRedraw = true;
  };

  stopAudio = () => {
    clearTimeout(this.foregroundRecovery?.timer);
    this.foregroundRecovery = null;
    this.pitchProcessingState.samplesSincePause = 0;
    this.setDetectedPitch(Number.NaN);
    this.state.startAttempt += 1;
    destroyRecorderAudioSession(this.audioSessionState);
    this.audioSessionState.context = null;
    this.audioSessionState.source = null;
    this.audioSessionState.stream = null;
    this.audioSessionState.captureNode = null;
    this.audioSessionState.analyser = null;
    this.audioSessionState.highResAnalyser = null;
    this.audioSessionState.silentOutputGain = null;
    this.audioSessionState.picaWindowSamples = createPicaWindowSamples(
      this.audioSessionState.sampleRate,
      this.state.pitchRange.minHz,
    );
    this.highResSpectrogramBuffers = null;
    this.state.volume = 0;
    this.state.frameDirty = false;
    this.setUi({ isAudioRunning: false });
  };

  restartAudio = () => {
    if (this.state.isStarting) {
      this.pendingAudioRestart = true;
    }
    if (this.state.ui.isAudioRunning) {
      this.stopAudio();
    }
    this.syncAudioState();
  };

  syncAudioState = () => {
    if (this.state.ui.isResolvingInitialMicPermission) return;

    const shouldRun =
      this.state.activeView !== "scales" &&
      (this.state.keepRunningInBackground || this.state.isForeground) &&
      this.state.ui.isWantedRunning;

    if (!shouldRun) {
      if (this.state.isStarting) {
        this.state.startAttempt += 1;
      }
      if (this.state.ui.isAudioRunning) {
        this.stopAudio();
      }
      return;
    }
    if (shouldRun && !this.state.ui.isAudioRunning) {
      this.startAudio();
      return;
    }
    if (this.state.ui.isAudioRunning && this.audioSessionState.stream) {
      setStreamListeningEnabled(this.audioSessionState.stream, this.state.ui.isWantedRunning);
    }
  };

  drawActiveChart = () => {
    if (this.state.activeView === "vibrato") {
      this.chartRenderers.vibrato.draw({
        smoothedPitchCentsRing: this.pitchProcessingState.smoothedPitchCentsRing,
        lineStrengthRing: this.pitchProcessingState.lineStrengthRing,
        vibratoRateHzRing: this.pitchProcessingState.vibratoRateHzRing,
      });
      return;
    }
    if (this.state.activeView === "spectrogram") {
      this.chartRenderers.spectrogram.draw({
        binCount: this.state.highResSpectrogram ? SPECTROGRAM_BIN_COUNT * 2 : SPECTROGRAM_BIN_COUNT,
        sampleRate: this.audioSessionState.sampleRate,
      });
      return;
    }
    this.chartRenderers.pitch.draw({
      smoothedPitchCentsRing: this.pitchProcessingState.smoothedPitchCentsRing,
      lineStrengthRing: this.pitchProcessingState.lineStrengthRing,
    });
  };

  renderLoop = (nowMs) => {
    if (this.state.runAt30Fps) {
      const lastFrameMs = this.renderState.lastFrameMs;
      if (lastFrameMs > 0 && nowMs - lastFrameMs <= 25) {
        this.renderState.rafId = requestAnimationFrame(this.renderLoop);
        return;
      }
      this.renderState.lastFrameMs = nowMs;
    } else {
      this.renderState.lastFrameMs = 0;
    }

    const didFrameDataChange = this.state.frameDirty;
    this.state.frameDirty = false;
    const previousDisplayedRate = this.renderState.displayedVibratoRate;
    let displayedRate = previousDisplayedRate;

    if (this.state.activeView === "vibrato") {
      const vibratoRateRing = this.pitchProcessingState.vibratoRateHzRing;
      const newestRate = vibratoRateRing.newest();
      let estimatedRate;
      if (Number.isFinite(newestRate)) {
        estimatedRate = newestRate;
        this.renderState.lastKnownVibratoRate = newestRate;
      } else if (previousDisplayedRate !== null) {
        estimatedRate = previousDisplayedRate;
      } else {
        estimatedRate =
          this.renderState.lastKnownVibratoRate ?? vibratoRateRing.findMostRecentFinite();
      }

      if (estimatedRate !== null) {
        if (previousDisplayedRate === null) {
          displayedRate = estimatedRate;
        } else {
          const elapsedSinceLastRateUpdateMs =
            this.renderState.lastVibratoRateUpdateMs === null
              ? 16
              : Math.max(0, nowMs - this.renderState.lastVibratoRateUpdateMs);
          const baseSmoothingFactor =
            1 - Math.exp(-elapsedSinceLastRateUpdateMs / VIBRATO_RATE_SMOOTHING_TIME_MS);
          displayedRate =
            previousDisplayedRate + (estimatedRate - previousDisplayedRate) * baseSmoothingFactor;
        }
        this.renderState.lastVibratoRateUpdateMs = nowMs;
      }
    }

    const shouldDrawNow = this.state.forceRedraw || didFrameDataChange;
    if (shouldDrawNow) {
      this.state.forceRedraw = false;
      this.drawActiveChart();
    }

    if (displayedRate !== previousDisplayedRate) {
      this.setUi({ vibratoRate: displayedRate });
    }
    this.renderState.displayedVibratoRate = displayedRate;
    this.renderState.rafId = requestAnimationFrame(this.renderLoop);
  };

  ensureRenderLoop = () => {
    if (!this.renderState.rafId) {
      this.renderState.rafId = requestAnimationFrame(this.renderLoop);
    }
  };

  teardownResizeObserver = () => {
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
  };

  setupResizeObserver = () => {
    this.teardownResizeObserver();
    const container = this.containerRef?.current;
    if (!container || typeof ResizeObserver !== "function") return;
    const onResize = () => {
      const nextWidth = Math.max(1, Math.floor(container.clientWidth ?? window.innerWidth));
      if (nextWidth !== this.state.chartWidthPx) {
        this.state.chartWidthPx = nextWidth;
        resizePitchProcessingState(
          this.pitchProcessingState,
          Math.max(1, Math.floor(DISPLAY_PIXELS_PER_SECOND * getChartSeconds(nextWidth))),
        );
        resetRawAudioState(this.rawAudioState, {
          sampleRate: this.audioSessionState.sampleRate,
          seconds: getChartSeconds(nextWidth),
        });
      }
      this.state.forceRedraw = true;
    };
    this.resizeObserver = new ResizeObserver(onResize);
    this.resizeObserver.observe(container);
    onResize();
  };

  attachCharts = ({ pitchCanvas, vibratoCanvas, spectrogramCanvas, container }) => {
    this.containerRef = container ?? null;
    this.chartRenderers.pitch.setCanvas(pitchCanvas ?? null);
    this.chartRenderers.vibrato.setCanvas(vibratoCanvas ?? null);
    this.chartRenderers.spectrogram.setCanvas(spectrogramCanvas ?? null);
    this.setupResizeObserver();
    this.state.forceRedraw = true;
  };

  detachCharts = () => {
    this.containerRef = null;
    this.chartRenderers.pitch.setCanvas(null);
    this.chartRenderers.vibrato.setCanvas(null);
    this.chartRenderers.spectrogram.setCanvas(null);
    this.teardownResizeObserver();
  };

  updateSettings = ({
    keepRunningInBackground,
    autoPauseOnSilence,
    runAt30Fps,
    highResSpectrogram,
    smoothing,
    minVolumeThreshold,
    pitchMinNote,
    pitchMaxNote,
    pitchLineColorMode,
    halfResolutionCanvas,
    spectrogramMinHz,
    spectrogramMaxHz,
  }) => {
    if (typeof keepRunningInBackground === "boolean") {
      this.state.keepRunningInBackground = keepRunningInBackground;
    }
    if (typeof autoPauseOnSilence === "boolean") {
      this.state.autoPauseOnSilence = autoPauseOnSilence;
    }
    if (typeof runAt30Fps === "boolean") {
      this.state.runAt30Fps = runAt30Fps;
    }
    if (typeof smoothing === "boolean") {
      this.state.smoothing = smoothing;
    }
    if (Number.isFinite(minVolumeThreshold) && minVolumeThreshold > 0) {
      this.state.minVolumeThreshold = minVolumeThreshold;
    }
    let shouldRestartAudio = false;
    if (typeof highResSpectrogram === "boolean") {
      if (highResSpectrogram !== this.state.highResSpectrogram) {
        if (this.state.isStarting && !this.state.ui.isAudioRunning) {
          this.pendingAudioRestart = true;
        }
        this.state.highResSpectrogram = highResSpectrogram;
        shouldRestartAudio = true;
      }
    }
    if (pitchMinNote && pitchMaxNote) {
      this.state.pitchRange = {
        minHz: noteNameToHz(pitchMinNote),
        maxHz: noteNameToHz(pitchMaxNote),
        minCents: noteNameToCents(pitchMinNote),
        maxCents: noteNameToCents(pitchMaxNote),
      };
      this.audioSessionState.picaWindowSamples = createPicaWindowSamples(
        this.audioSessionState.sampleRate,
        this.state.pitchRange.minHz,
      );
      this.pitchAudioState.ring.resize(this.audioSessionState.picaWindowSamples.length);
    }
    this.chartRenderers.pitch.updateOptions({
      minCents: this.state.pitchRange.minCents,
      maxCents: this.state.pitchRange.maxCents,
      lineColorMode: pitchLineColorMode,
      renderScale: halfResolutionCanvas ? 0.5 : 1,
    });
    this.chartRenderers.vibrato.updateOptions({
      lineColorMode: pitchLineColorMode,
      renderScale: halfResolutionCanvas ? 0.5 : 1,
    });
    this.chartRenderers.spectrogram.updateOptions({
      minHz: spectrogramMinHz,
      maxHz: spectrogramMaxHz,
      renderScale: halfResolutionCanvas ? 0.5 : 1,
    });
    this.state.forceRedraw = true;
    if (shouldRestartAudio && this.state.ui.isAudioRunning) {
      this.stopAudio();
    }
    this.syncAudioState();
  };

  setActiveView = (view) => {
    this.state.activeView = view;
    this.state.forceRedraw = true;
    this.syncAudioState();
  };

  setWantsToRun = (isWanted) => {
    if (!isWanted) {
      this.pitchProcessingState.samplesSincePause = 0;
      this.setDetectedPitch(Number.NaN);
    }
    this.setUi({ isWantedRunning: Boolean(isWanted), rawAudioShareError: "" });
    this.syncAudioState();
  };

  resolveInitialMicPermission = async () => {
    const permissionState = await queryMicrophonePermissionState();
    if (!this.state.ui.isResolvingInitialMicPermission) {
      return permissionState;
    }

    if (permissionState === "prompt") {
      this.setUi({
        isWantedRunning: false,
        hasRejectedMicPermission: false,
        isResolvingInitialMicPermission: false,
      });
      return permissionState;
    }

    if (permissionState === "denied") {
      this.setUi({
        isWantedRunning: false,
        hasRejectedMicPermission: true,
        isResolvingInitialMicPermission: false,
      });
      return permissionState;
    }

    this.setUi({ isResolvingInitialMicPermission: false });
    this.syncAudioState();
    return permissionState;
  };

  canShareRawAudio = () => {
    if (this.state.ui.isWantedRunning || !this.state.ui.hasEverRun) return false;
    if (this.rawAudioState.ring.sampleCount <= 0) return false;
    if (typeof navigator.share !== "function" || typeof navigator.canShare !== "function")
      return false;
    const file = createRawAudioExportFile(this.rawAudioState);
    return navigator.canShare({
      files: [file, new File([], "chart.png", { type: "image/png" })],
    });
  };

  canDownloadRawAudio = () => {
    if (this.state.ui.isWantedRunning || !this.state.ui.hasEverRun) return false;
    if (typeof window.showSaveFilePicker !== "function") return false;
    return this.rawAudioState.ring.sampleCount > 0;
  };

  shareRawAudio = async () => {
    this.setUi({ isSharingRawAudio: true, rawAudioShareError: "" });
    try {
      const file = createRawAudioExportFile(this.rawAudioState);
      const image = createChartCaptureFile(
        this.chartRenderers[this.state.activeView].canvas,
        file.name.replace(/\.wav$/, ".png"),
      );
      await navigator.share({
        files: [file, image],
        title: "Voicebox capture",
        text: "Pitch capture from Voicebox",
      });
      return true;
    } catch (error) {
      if (error?.name === "AbortError") {
        return false;
      }
      this.setUi({ rawAudioShareError: error?.message || "Unable to share audio." });
      return false;
    } finally {
      this.setUi({ isSharingRawAudio: false });
    }
  };

  downloadRawAudio = async () => {
    if (!this.canDownloadRawAudio()) return false;
    const file = createRawAudioExportFile(this.rawAudioState);
    try {
      const handle = await window.showSaveFilePicker({
        id: RAW_AUDIO_SAVE_PICKER_ID,
        suggestedName: file.name,
        types: [
          {
            description: "WAV audio",
            accept: {
              "audio/wav": [".wav"],
            },
          },
        ],
      });
      const writable = await handle.createWritable();
      await writable.write(file);
      await writable.close();
      return true;
    } catch (error) {
      if (error?.name === "AbortError") {
        return false;
      }
      throw error;
    }
  };

  startIfNeeded = () => {
    this.syncAudioState();
  };

  stop = () => {
    this.stopAudio();
  };

  destroy = () => {
    this.teardownResizeObserver();
    if (this.renderState.rafId) {
      cancelAnimationFrame(this.renderState.rafId);
      this.renderState.rafId = 0;
    }
    this.unsubscribeForeground?.();
    this.unsubscribeForeground = null;
    this.stopAudio();
    this.listeners.clear();
    this.detectedNoteListeners.clear();
  };

  setDetectedPitch = (cents) => {
    // Keep the current key until pitch crosses 15 cents beyond its normal halfway boundary.
    if (this.detectedNote && Math.abs(cents - noteNameToCents(this.detectedNote)) <= 65) return;
    const note = midiToNoteName(69 + (cents - noteNameToCents("A4")) / 100);
    if (note === this.detectedNote) return;
    this.detectedNote = note;
    for (const listener of this.detectedNoteListeners) listener(note);
  };

  subscribeDetectedNote = (listener) => {
    this.detectedNoteListeners.add(listener);
    listener(this.detectedNote);
    return () => this.detectedNoteListeners.delete(listener);
  };

  subscribeUi = (listener) => {
    this.listeners.add(listener);
    listener(this.state.ui);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getUiSnapshot = () => this.state.ui;
}

if (import.meta.env.MODE === "test") {
  globalThis.__resetRecordingEngineSingletonForTests = () => {
    if (!recordingEngineSingleton) return;
    recordingEngineSingleton.destroy();
    recordingEngineSingleton = null;
  };
}
