// Cross-browser namespace: Firefox exposes `browser`, Chromium exposes `chrome`.
// Every other file uses `ext` and stays identical across the three browsers.
// eslint-disable-next-line no-unused-vars
const ext = globalThis.browser ?? globalThis.chrome;
