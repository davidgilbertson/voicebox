import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, test, vi } from "vitest";
import { AppShell } from "../../src/AppShell.jsx";
import { playNote } from "../../src/ScalesPage/piano.js";
import { Piano } from "../../src/ScalesPage/Piano.jsx";
import { processPitchSample } from "../../src/Recorder/pitchProcessing.js";
import { appendRawAudioSamples } from "../../src/Recorder/rawAudio.js";
import { noteNameToCents, noteNameToHz } from "../../src/pitchScale.js";
import { PitchChartRenderer } from "../../src/Recorder/Pitch/pitchTools.js";

vi.mock("../../src/ScalesPage/piano.js", () => ({
  ensurePianoLoaded: vi.fn(async () => ({})),
  ensureMetronomeTickLoaded: vi.fn(async () => null),
  ensurePianoReadyForPlayback: vi.fn(async () => true),
  playNote: vi.fn(async () => ({ stop: vi.fn() })),
  playMetronomeTick: vi.fn(async () => {}),
  subscribeToPlayedNotes: () => () => {},
}));

describe("Pitch page", () => {
  test("The optional piano is hidden by default and its settings checkbox remembers showing and hiding it", async () => {
    const user = userEvent.setup();
    const { unmount } = render(<AppShell />);
    expect(screen.queryByRole("button", { name: "C4" })).toBeNull();

    await user.click(screen.getByLabelText("Open settings"));
    const checkbox = screen.getByRole("checkbox", { name: "Show piano on pitch page" });
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);
    await user.click(screen.getByLabelText("Close settings"));
    expect(screen.getByRole("button", { name: "C4" })).toBeInTheDocument();

    unmount();
    render(<AppShell />);
    expect(screen.getByRole("button", { name: "C4" })).toBeInTheDocument();
    await user.click(screen.getByLabelText("Open settings"));
    expect(screen.getByRole("checkbox", { name: "Show piano on pitch page" })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: "Show piano on pitch page" }));
    await user.click(screen.getByLabelText("Close settings"));
    expect(screen.queryByRole("button", { name: "C4" })).toBeNull();
    expect(localStorage.getItem("voicebox.showPitchPiano")).toBe("false");
  });

  test("The pitch piano uses the pitch range, plays notes without toggling recording, and stays off other recorder pages", async () => {
    localStorage.setItem("voicebox.showPitchPiano", "true");
    localStorage.setItem("voicebox.pitchMinNote", "C3");
    localStorage.setItem("voicebox.pitchMaxNote", "C5");
    localStorage.setItem("voicebox.scales.minNote", "C4");
    localStorage.setItem("voicebox.scales.maxNote", "C6");
    const user = userEvent.setup();
    render(<AppShell />);
    expect(screen.getByRole("button", { name: "C3" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "C5" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "B2" })).toBeNull();
    const engine = globalThis.__appRecordingEngineForTests;
    const setWantsToRun = vi.spyOn(engine, "setWantsToRun");
    const key = screen.getByRole("button", { name: "C4" });
    fireEvent.pointerDown(key, { button: 0, isPrimary: true });
    await user.click(key);
    expect(playNote).toHaveBeenCalledWith("C4", 0.8);
    expect(setWantsToRun).not.toHaveBeenCalled();

    for (const view of ["Spectrogram", "Vibrato"]) {
      await user.click(screen.getByRole("button", { name: view }));
      expect(screen.queryByRole("button", { name: "C4" })).toBeNull();
    }
    await user.click(screen.getByRole("button", { name: "Scales" }));
    expect(screen.getByRole("button", { name: "C4" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "C6" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "C3" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Pitch" }));
    expect(screen.getAllByRole("button", { name: "C4" })).toHaveLength(1);
    await user.click(screen.getByLabelText("Open settings"));
    await user.click(screen.getByLabelText("Decrease pitch minimum"));
    await user.click(screen.getByLabelText("Increase pitch maximum"));
    await user.click(screen.getByLabelText("Close settings"));
    expect(screen.getByRole("button", { name: "B2" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "C#5" })).toBeInTheDocument();
  });

  test("Detected notes highlight white and black keys only when enabled, clear on silence and pause, and remember the setting", async () => {
    localStorage.setItem("voicebox.showPitchPiano", "true");
    const user = userEvent.setup();
    const { unmount } = render(<AppShell />);
    const engine = globalThis.__appRecordingEngineForTests;
    const c4 = document.getElementById("piano-key-C4");
    const sharp = document.getElementById("piano-key-C#4");
    act(() => engine.setDetectedPitch(noteNameToCents("C4") + 20));
    expect(c4.style.visibility).not.toBe("hidden");
    await user.click(screen.getByLabelText("Open settings"));
    const checkbox = screen.getByRole("checkbox", { name: "Highlight detected pitch on piano" });
    expect(checkbox).not.toBeChecked();
    await user.click(checkbox);
    expect(c4.style.visibility).toBe("hidden");
    expect(c4.parentElement).toHaveClass("bg-blue-400");
    act(() => engine.setDetectedPitch(noteNameToCents("C#4") - 20));
    expect(c4.style.visibility).toBe("");
    expect(sharp.style.visibility).toBe("hidden");
    expect(sharp.parentElement).toHaveClass("bg-blue-600");
    act(() => engine.setDetectedPitch(Number.NaN));
    expect(sharp.style.visibility).toBe("");
    act(() => {
      engine.setDetectedPitch(noteNameToCents("C4"));
      engine.setWantsToRun(false);
    });
    expect(c4.style.visibility).toBe("");
    act(() => engine.setDetectedPitch(noteNameToCents("C4")));
    await user.click(checkbox);
    expect(c4.style.visibility).toBe("");
    expect(engine.detectedNoteListeners.size).toBe(0);
    await user.click(checkbox);
    await user.click(screen.getByRole("checkbox", { name: "Show piano on pitch page" }));
    expect(engine.detectedNoteListeners.size).toBe(0);
    await user.click(screen.getByRole("checkbox", { name: "Show piano on pitch page" }));
    expect(document.getElementById("piano-key-C4").style.visibility).toBe("hidden");
    expect(playNote).not.toHaveBeenCalled();
    unmount();
    render(<AppShell />);
    await user.click(screen.getByLabelText("Open settings"));
    expect(
      screen.getByRole("checkbox", { name: "Highlight detected pitch on piano" }),
    ).toBeChecked();
  });

  test("Live audio hops light the detected piano key and silence clears it", () => {
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(360);
    localStorage.setItem("voicebox.showPitchPiano", "true");
    localStorage.setItem("voicebox.highlightPitchPiano", "true");
    render(<AppShell />);
    const engine = globalThis.__appRecordingEngineForTests;
    const samples = new Float32Array(engine.audioSessionState.picaWindowSamples.length);
    for (let i = 0; i < samples.length; i++) {
      samples[i] = 0.5 * Math.sin((2 * Math.PI * noteNameToHz("C4") * i) / 48_000);
    }
    appendRawAudioSamples(engine.pitchAudioState, samples);
    engine.audioSessionState.analyser = {
      disconnect: vi.fn(),
      frequencyBinCount: engine.spectrogramBuffers.spectrumDb.length,
      getFloatFrequencyData: (target) => target.fill(-60),
    };
    engine.state.skipNextSpectrumFrame = false;
    engine.state.volume = 5;
    act(() => {
      engine.setUi({ isWantedRunning: true });
      for (let i = 0; i < 10; i++) engine.processCurrentAudioHop(samples);
    });
    expect(document.getElementById("piano-key-C4").style.visibility).toBe("hidden");
    engine.state.volume = 0;
    act(() => {
      for (let i = 0; i < 10; i++) engine.processCurrentAudioHop(samples);
    });
    expect(document.getElementById("piano-key-C4").style.visibility).toBe("");
  });

  test("Piano keys retain the current note around boundaries and switch beyond the 15-cent margin", () => {
    render(<AppShell />);
    const engine = globalThis.__appRecordingEngineForTests;
    const listener = vi.fn();
    engine.subscribeDetectedNote(listener);
    const c4 = noteNameToCents("C4");
    act(() => {
      for (const [offset, expected] of [
        [0, "C4"],
        [49, "C4"],
        [51, "C4"],
        [64, "C4"],
        [66, "C#4"],
        [51, "C#4"],
        [49, "C#4"],
        [36, "C#4"],
        [34, "C4"],
        [-64, "C4"],
        [-66, "B3"],
      ]) {
        engine.setDetectedPitch(c4 + offset);
        expect(engine.detectedNote).toBe(expected);
      }
      engine.setDetectedPitch(Number.NaN);
      engine.setDetectedPitch(c4 + 51);
    });
    expect(listener.mock.calls).toEqual([[null], ["C4"], ["C#4"], ["C4"], ["B3"], [null], ["C#4"]]);
  });

  test.each([4, 5, 6])(
    "Averaging and the switching margin keep %i Hz vibrato on one piano key",
    (rate) => {
      vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(360);
      render(<AppShell />);
      const engine = globalThis.__appRecordingEngineForTests;
      const listener = vi.fn();
      engine.subscribeDetectedNote(listener);
      act(() => {
        for (let i = 0; i < 150; i++) {
          const result = processPitchSample(engine.pitchProcessingState, {
            cents: noteNameToCents("C4") + 70 * Math.sin((2 * Math.PI * rate * i) / 75),
          });
          engine.setDetectedPitch(result.averagedPitchCents);
        }
        engine.stopAudio();
        const result = processPitchSample(engine.pitchProcessingState, {
          cents: noteNameToCents("D4"),
        });
        engine.setDetectedPitch(result.averagedPitchCents);
      });
      expect(listener.mock.calls).toEqual([[null], ["C4"], [null], ["D4"]]);
    },
  );

  test("Detected note listeners update only at note changes and clear when audio stops", () => {
    render(<AppShell />);
    const engine = globalThis.__appRecordingEngineForTests;
    const listener = vi.fn();
    const unsubscribe = engine.subscribeDetectedNote(listener);
    act(() => {
      engine.setDetectedPitch(noteNameToCents("A4"));
      engine.setDetectedPitch(noteNameToCents("A4") + 30);
      engine.stopAudio();
    });
    expect(listener.mock.calls).toEqual([[null], ["A4"], [null]]);
    unsubscribe();
    expect(engine.detectedNoteListeners.size).toBe(0);
  });

  test.each([
    ["C3", "C5"],
    ["A2", "F5"],
    ["C#3", "F#5"],
    ["A0", "C8"],
    ["B3", "C4"],
  ])(
    "C key centers match chart lines for %s to %s, including endpoint notes",
    (minNote, maxNote) => {
      render(<Piano minNote={minNote} maxNote={maxNote} alignToPitch />);
      const minCents = noteNameToCents(minNote);
      const maxCents = noteNameToCents(maxNote);
      const ctx = document.createElement("canvas").getContext("2d");
      const fillText = vi.spyOn(ctx, "fillText");
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(ctx);

      for (const height of [480, 960]) {
        const renderer = new PitchChartRenderer({ minCents, maxCents });
        fillText.mockClear();
        renderer.drawBackground(ctx, 200, height, maxCents - minCents);
        const cLines = fillText.mock.calls.filter(([note]) => /^C\d$/.test(note));
        expect(cLines.length).toBeGreaterThan(0);
        for (const [note, , y] of cLines) {
          const key = screen.getByRole("button", { name: note });
          const plot = key.parentElement;
          const topInset = parseFloat(plot.style.top);
          const bottomInset = parseFloat(plot.style.bottom);
          const centerPercent = parseFloat(key.style.top) + parseFloat(key.style.height) / 2;
          const keyCenter = topInset + (centerPercent / 100) * (height - topInset - bottomInset);
          expect(keyCenter).toBeCloseTo(y, 6);
        }
      }
    },
  );
});
