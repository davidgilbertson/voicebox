import colors from "tailwindcss/colors";

export function createChartCaptureFile(source, name) {
  const canvas = document.createElement("canvas");
  canvas.width = source.width;
  canvas.height = source.height;
  const ctx = canvas.getContext("2d");
  // Chart canvases are transparent over the app's black background.
  ctx.fillStyle = colors.black;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(source, 0, 0);

  // Encode synchronously so navigator.share still runs within the button gesture.
  // This work happens only on Share, never in the recording/render loop.
  const encoded = canvas.toDataURL("image/png").split(",")[1];
  const bytes = Uint8Array.from(atob(encoded), (character) => character.charCodeAt(0));
  return new File([bytes], name, { type: "image/png" });
}
