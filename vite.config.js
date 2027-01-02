export default {
  // GitHub Pages serves the app under /<repo>/. The deploy workflow sets BASE_PATH.
  base: process.env.BASE_PATH ?? "/",
};
