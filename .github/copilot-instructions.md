# GitHub Copilot Instructions for websocket-demo

This repository is a minimal **Vue 3 + TypeScript + Vite** demo that shows
how a client application can talk to a simple Express/WebSocket server. It
is not a full production project – the focus is on the WebSocket example.

---

## Big‑picture architecture

1. **Client**
   * Source lives under `src/` and is built by Vite.
   * `App.vue` is the only component that contains real logic. It
     establishes a `WebSocket` connection to `ws://localhost:3000`, keeps a
     list of messages, and renders a simple chat UI.
   * `components/HelloWorld.vue` is the default template from the Vue
     starter and is unused in the demo.
   * Configuration files like `tsconfig*.json`, `vite.config.ts` and
     `package.json` are the standard Vite/Vue 3 boilerplate.

2. **Server**
   * A plain Node script `server.cjs` runs an Express app on port 3000.
   * It serves static files from the project root and mounts a `ws` WebSocket
     server on the same HTTP server.  The only API route is `/api/health`.
   * The server is intentionally separate from the Vite dev server; they are
     started independently.

3. **Data flow**
   * Client opens a WebSocket to the server and sends chat messages.
   * Server echoes back a confirmation to the sender and broadcasts to other
     connected clients.  All logic lives in `server.cjs`.


## Developer workflows

* **Install dependencies**
  ```bash
  pnpm install
  ```
* **Run the client**
  ```bash
  pnpm dev            #starts Vite on default port 5173
  ```
* **Run the WebSocket server**
  ```bash
  node server.cjs
  ```
  (you can run both terminals side‑by‑side; there is no script to run them
  together).
* **Build for production**
  ```bash
  pnpm build          #runs `vue-tsc -b` then `vite build`
  ```
  The output appears in `dist/`.  The Express server is not involved in
  the build step; if you want to serve the production bundle you must copy
  `dist/` into a web server or modify `server.cjs` to point at it.
* **Preview built app**
  ```bash
  pnpm preview        #starts Vite's preview server
  ```

There are no test scripts in this repository; the only runtime is manual
inspection of the UI and the console logs produced by the server.


## Project-specific conventions

* Files use ES modules (`type: module` in `package.json`), except
  `server.cjs` which remains CommonJS because `ws` and Express examples are
  easier in CJS.
* Vue components use `<script setup lang="ts">` and rely heavily on
  `ref` from `vue`.  Non‑reactive values such as the `WebSocket` instance
  are declared with `let ws = null`.
* Comments in the code base are written in Chinese.  When adding new logic
  match the commenting style (numbered sections, explanation before code).
* Styling is done with scoped CSS inside components; there is no global
  stylesheet except `style.css` which is blank aside from the default
  template.


## Integration points & dependencies

* **External packages**: `vue`, `vite`, `express`, `ws`, plus TypeScript
  tooling (`vue-tsc`, `@types/node`).  There are no other runtime
  dependencies.
* **WebSocket endpoint**: `ws://localhost:3000`.  The client code assumes the
  server is reachable at that hard‑coded address.
* **Health check**: GET `/api/health` returning JSON; useful for verifying
  the Express process is running.
* **Static assets**: served from project root via `express.static()`; the
  Vite dev server serves files differently.  In production you might want
  to change `server.cjs` to serve from `dist/`.


## What an AI agent should know

* This repo is a small, self‑contained demo.  There are no unit tests,
  build pipelines, or CI scripts to worry about.
* When modifying the WebSocket logic, changes are needed in both
  `App.vue` and `server.cjs` because the client and server speak a very
  simple text protocol.
* The default run commands are the ones listed above; do not assume
  `npm run start` or other common scripts exist.
* Keep TypeScript types minimal – most of the code is untyped or uses
  `any`‑like inference.
* If you add new components, follow the existing style: `<script setup>`
  with `ref`/`reactive`, scoped CSS, and manual lifecycle hooks.


---

> 📢 **Feedback requested:** let me know if there are any gaps or areas that
> feel unclear.  I can adjust the instructions or add examples before we
> finalize them.