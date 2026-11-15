import colors from "tailwindcss/colors";
import { createPitchGridLines, PITCH_PLOT_Y_INSET as PLOT_Y_INSET } from "../../pitchScale.js";
import {
  clearCanvasWithViewport,
  createCanvasViewportState,
  drawWaveformTrace,
  syncCanvasViewport,
} from "../canvasTools.js";
import { mapWaveformIntensityToStrokeColor } from "../colorTools.js";

const GRID_LINE_COLORS = {
  octave: colors.slate[400],
  natural: colors.slate[600],
  accidental: colors.slate[800],
};

const GRID_LABEL_COLORS = {
  octave: colors.slate[300],
  natural: colors.slate[500],
  accidental: colors.slate[800],
};

const WAVEFORM_LINE_COLOR = colors.blue[400];
const LABEL_X = 4;
const PLOT_LEFT = 21;
const UNSTABLE_TAIL_ALPHAS = [0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.15, 0.1];

export class PitchChartRenderer {
  constructor({ minCents, maxCents, lineColorMode, renderScale }) {
    this.canvas = null;
    this.renderScale = renderScale;
    this.minCents = minCents;
    this.maxCents = maxCents;
    this.lineColorMode = lineColorMode;
    this.viewportState = createCanvasViewportState();
    this.backgroundCache = null;
    this.tailAlphaValues = new Float32Array(0);
  }

  setCanvas(canvas) {
    this.canvas = canvas;
  }

  updateOptions({ minCents, maxCents, lineColorMode, renderScale }) {
    if (Number.isFinite(minCents) && this.minCents !== minCents) {
      this.minCents = minCents;
      this.backgroundCache = null;
    }
    if (Number.isFinite(maxCents) && this.maxCents !== maxCents) {
      this.maxCents = maxCents;
      this.backgroundCache = null;
    }
    this.lineColorMode = lineColorMode;
    this.renderScale = renderScale;
  }

  drawBackground(ctx, width, height, centsSpan) {
    const cached = this.backgroundCache;
    const cacheValid =
      cached &&
      cached.width === width &&
      cached.height === height &&
      cached.minCents === this.minCents &&
      cached.maxCents === this.maxCents;
    if (cacheValid) {
      ctx.drawImage(cached.canvas, 0, 0);
      return;
    }

    const bgCanvas = cached?.canvas ?? document.createElement("canvas");
    if (bgCanvas.width !== width) bgCanvas.width = width;
    if (bgCanvas.height !== height) bgCanvas.height = height;
    const bgCtx = bgCanvas.getContext("2d");
    if (!bgCtx) return;

    bgCtx.clearRect(0, 0, width, height);
    const lines = createPitchGridLines({
      minCents: this.minCents,
      maxCents: this.maxCents,
    });
    if (lines.length) {
      const plotHeight = height - PLOT_Y_INSET * 2;
      bgCtx.lineWidth = 1;
      bgCtx.beginPath();
      for (const line of lines) {
        const normalized = (line.cents - this.minCents) / centsSpan;
        const y = PLOT_Y_INSET + plotHeight - normalized * plotHeight;
        bgCtx.strokeStyle = GRID_LINE_COLORS[line.tier];
        bgCtx.moveTo(PLOT_LEFT, y);
        bgCtx.lineTo(width, y);
        bgCtx.stroke();
        bgCtx.beginPath();
      }
      bgCtx.font = "12px system-ui";
      bgCtx.textAlign = "left";
      bgCtx.textBaseline = "middle";
      for (const line of lines) {
        if (!line.showLabel) continue;
        const normalized = (line.cents - this.minCents) / centsSpan;
        const y = PLOT_Y_INSET + plotHeight - normalized * plotHeight;
        bgCtx.fillStyle = GRID_LABEL_COLORS[line.tier];
        bgCtx.fillText(line.noteName.replace("#", ""), LABEL_X, y);
      }
    }

    this.backgroundCache = {
      canvas: bgCanvas,
      width,
      height,
      minCents: this.minCents,
      maxCents: this.maxCents,
    };
    ctx.drawImage(bgCanvas, 0, 0);
  }

  draw({ smoothedPitchCentsRing, lineStrengthRing }) {
    const canvas = this.canvas;
    if (!canvas) return;
    const centsSpan = this.maxCents - this.minCents;
    if (centsSpan <= 0) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const viewport = syncCanvasViewport({
      canvas,
      renderScale: this.renderScale,
      state: this.viewportState,
    });
    clearCanvasWithViewport(ctx, viewport);
    this.drawBackground(ctx, viewport.cssWidth, viewport.cssHeight, centsSpan);
    if (this.tailAlphaValues.length < smoothedPitchCentsRing.sampleCount) {
      this.tailAlphaValues = new Float32Array(smoothedPitchCentsRing.sampleCount);
    }
    this.tailAlphaValues.fill(1, 0, smoothedPitchCentsRing.sampleCount);
    const tailStart = Math.max(0, smoothedPitchCentsRing.sampleCount - UNSTABLE_TAIL_ALPHAS.length);
    const alphaStart =
      UNSTABLE_TAIL_ALPHAS.length - (smoothedPitchCentsRing.sampleCount - tailStart);
    for (let i = tailStart; i < smoothedPitchCentsRing.sampleCount; i += 1) {
      this.tailAlphaValues[i] = UNSTABLE_TAIL_ALPHAS[alphaStart + i - tailStart];
    }

    drawWaveformTrace({
      ctx,
      valuesRing: smoothedPitchCentsRing,
      colorValuesRing: lineStrengthRing,
      alphaValues: this.tailAlphaValues,
      xInsetLeft: PLOT_LEFT,
      yInsetTop: PLOT_Y_INSET,
      yInsetBottom: PLOT_Y_INSET,
      mapValueToY: (value, _height, plotTop, plotHeight) => {
        const normalized = (value - this.minCents) / centsSpan;
        return plotTop + plotHeight - normalized * plotHeight;
      },
      mapColorValueToStroke: (intensity) =>
        mapWaveformIntensityToStrokeColor(intensity, WAVEFORM_LINE_COLOR, this.lineColorMode),
      plotWidth: viewport.cssWidth,
      plotHeight: viewport.cssHeight,
    });
  }
}
