const isolationHeaders = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};

export default {
  // GitHub Pages serves the app under /<repo>/. The deploy workflow sets BASE_PATH.
  base: process.env.BASE_PATH ?? "/",
  server: { headers: isolationHeaders },
  preview: { headers: isolationHeaders },
};
