import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const repo = fileURLToPath(new URL("..", import.meta.url));

export default defineConfig({
  root: "web",
  plugins: [react()],
  resolve: {
    // the live preview plays the render's own composition (render/src), not a copy of it
    alias: { "@render/Montage": fileURLToPath(new URL("../render/src/Montage.tsx", import.meta.url)) },
    // render/src would otherwise take React and Remotion from render/node_modules: two copies break the Player
    dedupe: ["react", "react-dom", "remotion"],
  },
  server: { fs: { allow: [repo] } },
});
