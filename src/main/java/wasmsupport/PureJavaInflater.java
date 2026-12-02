package wasmsupport;

import com.jcraft.jzlib.JZlib;

import java.util.zip.DataFormatException;

/**
 * java.util.zip.Inflater semantics on top of jzlib (pure Java). Used by substitutions.Inflater_Substitutions
 * in the wasm build; a plain class so it can be tested on the JVM against the real Inflater.
 */
public final class PureJavaInflater {
  private final boolean nowrap;
  private com.jcraft.jzlib.Inflater jz;
  private byte[] input = new byte[0];
  private int inputPos;
  private int inputLim;
  private boolean finished;
  private boolean needDict;
  // jzlib decodes into its sliding window and may have consumed all input while output is still pending.
  // If the last call filled the caller's buffer completely, assume more output may follow.
  private boolean outputFull;
  private long bytesRead;
  private long bytesWritten;
  private final com.jcraft.jzlib.Adler32 adler = new com.jcraft.jzlib.Adler32(); // jzlib resets its own at stream end

  public PureJavaInflater(boolean nowrap) {
    this.nowrap = nowrap;
    reset();
  }

  public void setInput(byte[] b, int off, int len) {
    if (off < 0 || len < 0 || off > b.length - len) throw new ArrayIndexOutOfBoundsException();
    input = b;
    inputPos = off;
    inputLim = off + len;
  }

  public void setDictionary(byte[] b, int off, int len) {
    if (off < 0 || len < 0 || off > b.length - len) throw new ArrayIndexOutOfBoundsException();
    byte[] d = new byte[len];
    System.arraycopy(b, off, d, 0, len);
    int err = jz.inflateSetDictionary(d, len);
    if (err != JZlib.Z_OK) throw new IllegalArgumentException("invalid dictionary");
    needDict = false;
  }

  public int getRemaining() { return inputLim - inputPos; }
  public boolean needsInput() { return inputLim - inputPos <= 0; }
  /** Same contract as the package-private Inflater.hasPendingOutput() used by InflaterInputStream. */
  public boolean hasPendingOutput() { return outputFull; }
  public boolean needsDictionary() { return needDict; }
  public boolean finished() { return finished; }

  public int inflate(byte[] out, int off, int len) throws DataFormatException {
    if (off < 0 || len < 0 || off > out.length - len) throw new ArrayIndexOutOfBoundsException();
    if (finished || needDict || len == 0) return 0;
    jz.setInput(input, inputPos, inputLim - inputPos, false);
    jz.setOutput(out, off, len);
    int availInBefore = jz.avail_in;
    int err = jz.inflate(JZlib.Z_NO_FLUSH);
    int consumed = availInBefore - jz.avail_in;
    int produced = len - jz.avail_out;
    inputPos += consumed;
    bytesRead += consumed;
    bytesWritten += produced;
    outputFull = produced == len;
    if (!nowrap && produced > 0) adler.update(out, off, produced);
    switch (err) {
      case JZlib.Z_STREAM_END -> finished = true;
      case JZlib.Z_NEED_DICT -> needDict = true;
      case JZlib.Z_OK, JZlib.Z_BUF_ERROR -> { }
      default -> throw new DataFormatException(jz.msg != null ? jz.msg : "invalid deflate data (" + err + ")");
    }
    return produced;
  }

  public int getAdler() { return (int) adler.getValue(); }
  public long getBytesRead() { return bytesRead; }
  public long getBytesWritten() { return bytesWritten; }

  public void reset() {
    jz = new com.jcraft.jzlib.Inflater();
    jz.init(15, nowrap); // jzlib negates the window bits itself when nowrap
    input = new byte[0];
    inputPos = inputLim = 0;
    finished = needDict = outputFull = false;
    bytesRead = bytesWritten = 0;
    adler.reset();
  }

  public void end() {
    if (jz != null) jz.end();
  }
}
