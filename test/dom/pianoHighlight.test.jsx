import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { Piano } from "../../src/ScalesPage/Piano.jsx";
import { playNote } from "../../src/ScalesPage/piano.js";

const listeners = new Set();
const playNoteMock = vi.fn(async (note, durationSeconds, options = {}) => {
  if (options.emitHighlight !== false) {
    for (const listener of listeners) {
      listener({ note, durationSeconds });
    }
  }
  return { stop: vi.fn() };
});

vi.mock("../../src/ScalesPage/piano.js", () => ({
  playNote: (...args) => playNoteMock(...args),
  subscribeToPlayedNotes: (listener) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
}));

beforeEach(() => {
  playNoteMock.mockClear();
  listeners.clear();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Pitch page", () => {
  test("Played keys take priority over microphone highlights until the last key finishes", async () => {
    let detectedNote = "D4";
    const detectionListeners = new Set();
    render(
      <Piano
        subscribeToDetectedNotes={(listener) => {
          detectionListeners.add(listener);
          listener(detectedNote);
          return () => detectionListeners.delete(listener);
        }}
      />,
    );
    const d4 = document.getElementById("piano-key-D4");
    const e4 = document.getElementById("piano-key-E4");
    expect(d4.style.visibility).toBe("hidden");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "C4" })));
    expect(d4.style.visibility).toBe("");
    detectedNote = "E4";
    detectionListeners.forEach((listener) => listener(detectedNote));
    expect(e4.style.visibility).toBe("");
    vi.advanceTimersByTime(500);
    await act(async () => fireEvent.pointerDown(screen.getByRole("button", { name: "C#4" })));
    vi.advanceTimersByTime(799);
    expect(e4.style.visibility).toBe("");
    vi.advanceTimersByTime(1);
    expect(e4.style.visibility).toBe("hidden");
  });
});

describe("Scales page", () => {
  describe("Piano", () => {
    test.each(["C4", "C#4"])(
      "Keyboard activation keeps playing %s after audio starts without doubling pointer notes",
      async (note) => {
        render(<Piano />);
        const key = screen.getByRole("button", { name: note });
        await act(async () => fireEvent.click(key, { detail: 1 }));
        await act(async () => fireEvent.click(key, { detail: 0 }));
        expect(playNoteMock).toHaveBeenCalledTimes(2);
        await act(async () => {
          fireEvent.pointerDown(key);
          fireEvent.click(key, { detail: 1 });
        });
        expect(playNoteMock).toHaveBeenCalledTimes(3);
      },
    );
    test.each([false, true])(
      "Rounded keys have black backing while keeping their blue highlight layers (pitch alignment: %s)",
      (alignToPitch) => {
        const { container } = render(<Piano alignToPitch={alignToPitch} />);
        expect(container.firstElementChild).toHaveClass("bg-black");
        expect(screen.getByRole("button", { name: "C4" })).toHaveClass("bg-blue-400");
        expect(screen.getByRole("button", { name: "C#4" })).toHaveClass("bg-blue-600");
      },
    );

    test("Pressing a key highlights it while the note sounds", async () => {
      render(<Piano />);
      const c4Key = screen.getByRole("button", { name: "C4" });
      const c4Overlay = document.getElementById("piano-key-C4");
      expect(c4Overlay).toBeTruthy();
      const overlayAnimate = vi.fn();
      c4Overlay.animate = overlayAnimate;

      act(() => {
        fireEvent.click(c4Key);
      });

      expect(playNoteMock).toHaveBeenCalledWith("C4", 0.8);
      expect(overlayAnimate).toHaveBeenCalledWith(
        [
          { opacity: 1, offset: 0 },
          { opacity: 0, offset: 0.05 },
          { opacity: 0.5, offset: 0.95 },
          { opacity: 1, offset: 1 },
        ],
        {
          duration: 800,
          easing: "linear",
          fill: "none",
        },
      );
    });

    test("Programmatically played MIDI notes highlight the matching piano keys", async () => {
      render(<Piano />);
      const d2Overlay = document.getElementById("piano-key-D2");
      expect(d2Overlay).toBeTruthy();
      const overlayAnimate = vi.fn();
      d2Overlay.animate = overlayAnimate;

      await act(async () => {
        await playNote(38, 0.25);
      });

      expect(overlayAnimate).toHaveBeenCalledWith(
        [
          { opacity: 1, offset: 0 },
          { opacity: 0, offset: 0.05 },
          { opacity: 0.5, offset: 0.95 },
          { opacity: 1, offset: 1 },
        ],
        {
          duration: 250,
          easing: "linear",
          fill: "none",
        },
      );
    });
  });
});
