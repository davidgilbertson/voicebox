import { readFileSync } from "node:fs";
import { join } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";

const APP_DISPLAY_NAME = "Voicebox";

export default defineConfig(({ command }) => {
  const buildTime = new Date();
  const buildTimeSydneyDisplay = new Intl.DateTimeFormat("en-US", {
    timeZone: "Australia/Sydney",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    hour12: true,
  }).format(buildTime);
  // Mobile microphone testing uses the same mkcert files across local projects.
  const certDir = command === "serve" ? join(process.env.LOCALAPPDATA, "dev-certs") : undefined;
  return {
    define: {
      __BUILD_TIME_SYDNEY__: JSON.stringify(buildTimeSydneyDisplay),
    },
    plugins: [
      react(),
      tailwindcss(),
      cloudflare(),
      VitePWA({
        registerType: "autoUpdate",
        includeAssets: ["**/*", "!_headers", "!**/_headers"],
        manifest: {
          id: "/",
          name: APP_DISPLAY_NAME,
          short_name: APP_DISPLAY_NAME,
          description:
            "Online vocal training app with real-time pitch tracking, spectrogram analysis, and vocal vibrato practice.",
          start_url: "/",
          display: "standalone",
          orientation: "portrait",
          theme_color: "#000",
          background_color: "#000",
          icons: [
            {
              src: "/icon-voice-192.png",
              sizes: "192x192",
              type: "image/png",
              purpose: "any maskable",
            },
            {
              src: "/icon-voice-512.png",
              sizes: "512x512",
              type: "image/png",
              purpose: "any maskable",
            },
            {
              src: "/icon-voice.svg",
              sizes: "any",
              type: "image/svg+xml",
              purpose: "any maskable",
            },
          ],
        },
        workbox: {
          navigateFallback: "/index.html",
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        },
      }),
    ],
    server: {
      port: 8089,
      strictPort: true,
      host: true,
      https: certDir && {
        cert: readFileSync(join(certDir, "dev-server.pem")),
        key: readFileSync(join(certDir, "dev-server-key.pem")),
      },
    },
  };
});
