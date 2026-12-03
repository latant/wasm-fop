package substitutions;

import com.oracle.svm.core.annotate.Substitute;
import com.oracle.svm.core.annotate.TargetClass;
import wasmsupport.PureJavaDeflater;

import java.nio.ByteBuffer;

/**
 * Replaces java.util.zip.Deflater as a whole with a pure-Java implementation ({@link PureJavaDeflater}, jzlib), so
 * FOP can compress PDF streams (its default "flate" filter) in wasm. Like Inflater, Web Image stubs Deflater's
 * natives (including initIDs() in its static initializer); a class-level substitution supersedes them.
 */
@Substitute
@TargetClass(className = "java.util.zip.Deflater")
public final class Deflater_Substitutions {

  private final PureJavaDeflater impl;

  @Substitute public Deflater_Substitutions(int level, boolean nowrap) { impl = new PureJavaDeflater(level, nowrap); }
  @Substitute public Deflater_Substitutions(int level) { this(level, false); }
  @Substitute public Deflater_Substitutions() { this(-1, false); }

  @Substitute public void setInput(byte[] b, int off, int len) { impl.setInput(b, off, len); }
  @Substitute public void setInput(byte[] b) { impl.setInput(b, 0, b.length); }
  @Substitute public void setInput(ByteBuffer b) { byte[] c = new byte[b.remaining()]; b.get(c); impl.setInput(c, 0, c.length); }
  @Substitute public void setDictionary(byte[] b, int off, int len) { impl.setDictionary(b, off, len); }
  @Substitute public void setDictionary(byte[] b) { impl.setDictionary(b, 0, b.length); }
  @Substitute public void setDictionary(ByteBuffer b) { byte[] c = new byte[b.remaining()]; b.get(c); impl.setDictionary(c, 0, c.length); }
  @Substitute public void setStrategy(int strategy) { impl.setStrategy(strategy); }
  @Substitute public void setLevel(int level) { impl.setLevel(level); }
  @Substitute public boolean needsInput() { return impl.needsInput(); }
  @Substitute public void finish() { impl.finish(); }
  @Substitute public boolean finished() { return impl.finished(); }
  @Substitute boolean shouldFinish() { return impl.shouldFinish(); }
  @Substitute public int deflate(byte[] b, int off, int len) { return impl.deflate(b, off, len, 0); }
  @Substitute public int deflate(byte[] b) { return impl.deflate(b, 0, b.length, 0); }
  @Substitute public int deflate(byte[] b, int off, int len, int flush) { return impl.deflate(b, off, len, flush); }
  @Substitute public int deflate(ByteBuffer out) { return deflate(out, 0); }

  @Substitute
  public int deflate(ByteBuffer out, int flush) {
    byte[] tmp = new byte[out.remaining()];
    int n = impl.deflate(tmp, 0, tmp.length, flush);
    out.put(tmp, 0, n);
    return n;
  }

  @Substitute public int getAdler() { return impl.getAdler(); }
  @Substitute public int getTotalIn() { return (int) impl.getBytesRead(); }
  @Substitute public long getBytesRead() { return impl.getBytesRead(); }
  @Substitute public int getTotalOut() { return (int) impl.getBytesWritten(); }
  @Substitute public long getBytesWritten() { return impl.getBytesWritten(); }
  @Substitute public void reset() { impl.reset(); }
  @Substitute public void end() { impl.end(); }
  @Substitute public void close() { impl.end(); }
}
