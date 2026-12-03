package wasmsupport;

import com.jcraft.jzlib.JZlib;

/**
 * java.util.zip.Deflater semantics on top of jzlib (pure Java, a port of zlib). Used by
 * substitutions.Deflater_Substitutions in the wasm build, where the JDK's native zlib is not available; a plain class
 * so it can be tested on the JVM against the real Deflater (PureJavaDeflaterTest).
 */
public final class PureJavaDeflater {
  // java.util.zip.Deflater constants (same values as zlib/jzlib)
  private static final int NO_FLUSH = 0, SYNC_FLUSH = 2, FULL_FLUSH = 3;

  private final boolean nowrap;
  private int level;
  private int strategy = 0;
  private boolean paramsChanged;
  private com.jcraft.jzlib.Deflater jz;
  private byte[] input = new byte[0];
  private int inputPos;
  private int inputLim;
  private boolean finish;
  private boolean finished;
  private long bytesRead;
  private long bytesWritten;

  public PureJavaDeflater(int level, boolean nowrap) {
    if ((level < 0 || level > 9) && level != -1) throw new IllegalArgumentException("invalid compression level");
    this.level = level;
    this.nowrap = nowrap;
    reset();
  }

  public void setInput(byte[] b, int off, int len) {
    if (off < 0 || len < 0 || off > b.length - len) throw new ArrayIndexOutOfBoundsException();
    ensureOpen();
    input = b;
    inputPos = off;
    inputLim = off + len;
  }

  public void setDictionary(byte[] b, int off, int len) {
    if (off < 0 || len < 0 || off > b.length - len) throw new ArrayIndexOutOfBoundsException();
    ensureOpen();
    byte[] d = new byte[len];
    System.arraycopy(b, off, d, 0, len);
    int err = jz.setDictionary(d, len);
    if (err != JZlib.Z_OK) throw new IllegalArgumentException("invalid dictionary");
  }

  public void setStrategy(int strategy) {
    if (strategy < 0 || strategy > 2) throw new IllegalArgumentException();
    if (this.strategy != strategy) { this.strategy = strategy; paramsChanged = true; }
  }

  public void setLevel(int level) {
    if ((level < 0 || level > 9) && level != -1) throw new IllegalArgumentException("invalid compression level");
    if (this.level != level) { this.level = level; paramsChanged = true; }
  }

  public boolean needsInput() { return inputLim - inputPos <= 0; }
  public void finish() { finish = true; }
  public boolean finished() { return finished; }
  /** Same contract as the package-private Deflater.shouldFinish() used by DeflaterOutputStream. */
  public boolean shouldFinish() { return finish && !finished; }

  public int deflate(byte[] out, int off, int len, int flush) {
    if (off < 0 || len < 0 || off > out.length - len) throw new ArrayIndexOutOfBoundsException();
    if (flush != NO_FLUSH && flush != SYNC_FLUSH && flush != FULL_FLUSH) throw new IllegalArgumentException();
    ensureOpen();
    if (finished || len == 0) return 0;
    jz.setInput(input, inputPos, inputLim - inputPos, false);
    jz.setOutput(out, off, len);
    int availInBefore = jz.avail_in;
    int err;
    if (paramsChanged) {
      // like the JDK: deflateParams first; it flushes what was compressed with the old settings
      err = jz.params(level, strategy);
      if (err == JZlib.Z_OK) paramsChanged = false;
    } else {
      err = jz.deflate(finish ? JZlib.Z_FINISH : flush);
    }
    int consumed = availInBefore - jz.avail_in;
    int produced = len - jz.avail_out;
    inputPos += consumed;
    bytesRead += consumed;
    bytesWritten += produced;
    switch (err) {
      case JZlib.Z_STREAM_END -> finished = true;
      case JZlib.Z_OK, JZlib.Z_BUF_ERROR -> { }
      default -> throw new IllegalStateException(jz.msg != null ? jz.msg : "deflate failed (" + err + ")");
    }
    return produced;
  }

  public int getAdler() { ensureOpen(); return nowrap ? 1 : (int) jz.getAdler(); }
  public long getBytesRead() { return bytesRead; }
  public long getBytesWritten() { return bytesWritten; }

  public void reset() {
    if (jz != null) jz.end();
    jz = new com.jcraft.jzlib.Deflater();
    int err = jz.init(level, 15, nowrap); // jzlib negates the window bits itself when nowrap
    if (err != JZlib.Z_OK) throw new IllegalStateException("deflateInit failed (" + err + ")");
    if (strategy != 0) jz.params(level, strategy);
    paramsChanged = false;
    input = new byte[0];
    inputPos = inputLim = 0;
    finish = finished = false;
    bytesRead = bytesWritten = 0;
  }

  public void end() {
    if (jz != null) { jz.end(); jz = null; }
  }

  private void ensureOpen() {
    if (jz == null) throw new NullPointerException("Deflater has been closed");
  }
}
