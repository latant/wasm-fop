// Runs the wasm-fop engine in a Web Worker so rendering never blocks the editor.
// Protocol:
//   -> { id, type: 'render', files: [{ uri, bytes: ArrayBuffer }], input, config }
//   <- { type: 'ready', ms } | { type: 'fatal', message }
//   <- { id, type: 'result', ok: true, pdf: ArrayBuffer, events, ms }
//   <- { id, type: 'result', ok: false, error: { message, type, line, column, causes }, events, ms }
import createFop from './engine/fop.mjs';

let fop;
const started = performance.now();
const ready = createFop()
  .then((instance) => {
    fop = instance;
    self.postMessage({ type: 'ready', ms: Math.round(performance.now() - started) });
  })
  .catch((e) => self.postMessage({ type: 'fatal', message: String((e && e.message) || e) }));

self.onmessage = async ({ data }) => {
  if (data.type !== 'render') return;
  await ready;
  if (!fop) return;
  const t = performance.now();
  const events = [];
  try {
    fop.clearFiles();
    for (const f of data.files) fop.setFile(f.uri, new Uint8Array(f.bytes));
    const pdf = fop.transform({ input: data.input, config: data.config, onEvent: (ev) => events.push(ev) });
    const ms = Math.round(performance.now() - t);
    self.postMessage({ id: data.id, type: 'result', ok: true, pdf: pdf.buffer, events, ms }, [pdf.buffer]);
  } catch (e) {
    const error = { message: String((e && e.message) || e), type: e.type ?? null, line: e.line ?? null,
      column: e.column ?? null, causes: e.causes ?? [] };
    self.postMessage({ id: data.id, type: 'result', ok: false, error, events: e.events ?? events,
      ms: Math.round(performance.now() - t) });
  }
};
