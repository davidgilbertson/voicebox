import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { RecordingEngine } from "../../src/Recorder/RecordingEngine.js";
import { createRecordingEngineConfig } from "../utils/engineConfig.js";

describe("Recorder pages > Recovery after sleep", () => {
  let engine;
  let context;
  let track;
  let requestMicrophone;

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn(() => 1),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());
    vi.stubGlobal(
      "AudioWorkletNode",
      class extends window.AudioWorkletNode {
        constructor() {
          super();
          this.port.postMessage = () => {};
        }
      },
    );
    window.__setForegroundForTests({ visible: true, focused: true });
    track = { readyState: "live", muted: false, stop: vi.fn() };
    requestMicrophone = vi.spyOn(navigator.mediaDevices, "getUserMedia").mockResolvedValue({
      getAudioTracks: () => [track],
      getTracks: () => [track],
    });
    engine = new RecordingEngine({
      ...createRecordingEngineConfig(),
      keepRunningInBackground: true,
    });
    await engine.startAudio();
    engine.setUi({ isResolvingInitialMicPermission: false });
    context = engine.audioSessionState.context;
    context.state = "running";
    vi.spyOn(context, "resume");
    requestMicrophone.mockClear();
  });

  afterEach(() => engine.destroy());

  function sendSilence() {
    engine.audioSessionState.captureNode.port.onmessage({
      data: {
        sampleCount: engine.state.hopSize,
        volume: 0,
        samples: new Float32Array(engine.state.hopSize),
      },
    });
  }

  test("Healthy capture, including silence, returns without requesting the microphone again", async () => {
    engine.onForegroundChange(false);
    engine.onForegroundChange(true);
    sendSilence();
    await vi.advanceTimersByTimeAsync(2000);
    expect(requestMicrophone).not.toHaveBeenCalled();
    expect(context.resume).not.toHaveBeenCalled();
  });

  test.each(["interrupted", "suspended"])(
    "A %s context is resumed without replacing capture when samples return",
    async (state) => {
      engine.onForegroundChange(false);
      context.state = state;
      engine.onForegroundChange(true);
      expect(context.resume).toHaveBeenCalledTimes(1);
      context.state = "running";
      sendSilence();
      await vi.advanceTimersByTimeAsync(2000);
      expect(requestMicrophone).not.toHaveBeenCalled();
    },
  );

  test.each(["pending", "rejected"])(
    "A %s resume attempt does not prevent replacing stalled capture",
    async (result) => {
      vi.spyOn(console, "warn").mockImplementation(() => {});
      context.resume.mockImplementation(() =>
        result === "pending" ? new Promise(() => {}) : Promise.reject(new Error("Interrupted")),
      );
      engine.onForegroundChange(false);
      context.state = "interrupted";
      engine.onForegroundChange(true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(requestMicrophone).toHaveBeenCalledTimes(1);
    },
  );

  test.each(["stalled", "muted"])(
    "Capture that is %s requests a fresh microphone session once after returning",
    async (failure) => {
      engine.onForegroundChange(false);
      if (failure === "muted") track.muted = true;
      engine.onForegroundChange(true);
      engine.onForegroundChange(true);
      if (failure !== "stalled") sendSilence();
      expect(requestMicrophone).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(250);
      expect(requestMicrophone).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(100);
      expect(requestMicrophone).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(10000);
      expect(requestMicrophone).toHaveBeenCalledTimes(1);
    },
  );

  test("An ended microphone track is replaced immediately on return", async () => {
    engine.onForegroundChange(false);
    track.readyState = "ended";
    engine.onForegroundChange(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(requestMicrophone).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(requestMicrophone).toHaveBeenCalledTimes(1);
  });

  test("Temporary microphone muting can recover without a fresh request", async () => {
    engine.onForegroundChange(false);
    track.muted = true;
    engine.onForegroundChange(true);
    await vi.advanceTimersByTimeAsync(200);
    track.muted = false;
    sendSilence();
    await vi.advanceTimersByTimeAsync(2000);
    expect(requestMicrophone).not.toHaveBeenCalled();
  });

  test.each(["pause", "background", "scales", "destroy"])(
    "Pending recovery is cancelled on %s",
    async (action) => {
      engine.onForegroundChange(false);
      engine.onForegroundChange(true);
      if (action === "pause") engine.setWantsToRun(false);
      if (action === "background") engine.onForegroundChange(false);
      if (action === "scales") engine.setActiveView("scales");
      if (action === "destroy") engine.destroy();
      await vi.advanceTimersByTimeAsync(2000);
      expect(requestMicrophone).not.toHaveBeenCalled();
    },
  );

  test("Deliberately paused recording stays paused after returning", async () => {
    engine.setWantsToRun(false);
    engine.onForegroundChange(false);
    engine.onForegroundChange(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(requestMicrophone).not.toHaveBeenCalled();
    expect(engine.getUiSnapshot().isWantedRunning).toBe(false);
  });

  test("With background capture disabled, returning starts one new session as before", async () => {
    engine.updateSettings({ keepRunningInBackground: false });
    engine.onForegroundChange(false);
    engine.onForegroundChange(true);
    await vi.advanceTimersByTimeAsync(2000);
    expect(requestMicrophone).toHaveBeenCalledTimes(1);
    expect(context.resume).not.toHaveBeenCalled();
  });
});
