// Types for wasm-fop: Apache FOP 2.11 compiled to WebAssembly.

/** Anything setFile accepts. Strings are stored as UTF-8. */
export type FileData = Uint8Array | ArrayBuffer | ArrayBufferView | string;

export interface CreateFopOptions {
  /**
   * URL or file path of `fop.js.wasm`. Default: next to the module (`new URL('./fop.js.wasm', import.meta.url)` in
   * the ES module, the directory of `fop.js` in Node).
   */
  wasmPath?: string | URL;
  /**
   * The engine itself, so nothing is fetched: the bytes of `fop.js.wasm`, or a compiled `WebAssembly.Module`
   * (faster to instantiate again, but keeps the compiled code in memory while you hold it).
   */
  wasm?: ArrayBuffer | ArrayBufferView | WebAssembly.Module;
  /** Java-side console logging. Default 'off'. */
  logLevel?: LogLevel;
}

export type LogLevel = 'off' | 'error' | 'warn' | 'info' | 'debug';

/** A problem FOP reported while it carried on (missing image, font substituted, overflow, ...). */
export interface FopEvent {
  severity: 'WARN' | 'ERROR' | 'FATAL';
  /** FOP event id, e.g. 'org.apache.fop.ResourceEventProducer.imageNotFound'. */
  id: string;
  message: string;
  /** Position in the input document, or null if FOP did not report one. */
  line: number | null;
  column: number | null;
  /** Java exception attached to the event, if any. */
  cause: { type: string; message: string } | null;
}

export interface TransformOptions {
  /** URI (or bare name, e.g. 'doc.fo') of the XSL-FO document registered with setFile. */
  input: string;
  /**
   * URI of a FOP configuration registered with setFile. Optional: the default resolves everything under file:///,
   * uses only the 14 standard PDF fonts, and writes uncompressed streams without an sRGB output intent.
   * Your own config must contain `<filterList><value>null</value></filterList>` (no compression in wasm yet).
   */
  config?: string;
  /** Called for each FOP warning/error after the render. */
  onEvent?: (event: FopEvent) => void;
  /** Throw a FopError if FOP reported any ERROR/FATAL event, instead of returning a PDF with content missing. */
  failOnError?: boolean;
}

export interface Fop {
  /** Register or replace a resource. 'doc.fo' and '/img/a.png' mean file:///doc.fo and file:///img/a.png. */
  setFile(uri: string, data: FileData): void;
  removeFile(uri: string): void;
  clearFiles(): void;
  setLogLevel(level: LogLevel): void;
  /** Render to PDF. Synchronous: blocks the calling thread (use a Web Worker in browsers). */
  transform(options: TransformOptions): Uint8Array;
}

/** Error thrown by wasm-fop. */
export declare class FopError extends Error {
  readonly name: 'FopError';
  /** Most specific Java exception class, e.g. 'org.apache.fop.fo.ValidationException'. */
  readonly type: string | null;
  readonly line: number | null;
  readonly column: number | null;
  /** Java cause chain, outermost first. */
  readonly causes: { type: string; message: string }[];
  /** FOP events up to the failure. */
  readonly events: FopEvent[];
}

/** Load and instantiate the engine (about 0.35 s after download). Create one instance per thread and reuse it. */
export declare function createFop(options?: CreateFopOptions): Promise<Fop>;
export default createFop;
