package substitutions;

import com.oracle.svm.core.annotate.Substitute;
import com.oracle.svm.core.annotate.TargetClass;
import wasmsupport.PureJavaInflater;

import java.nio.ByteBuffer;
import java.util.zip.DataFormatException;

/**
 * Replaces java.util.zip.Inflater as a whole with a pure-Java implementation ({@link PureJavaInflater}, jzlib).
 * Web Image stubs Inflater's natives to throw, including initIDs() called from its static initializer, so the
 * class cannot even be initialized and every PNG decode fails. Method-level substitutions would conflict with
 * Web Image's own; a class-level substitution supersedes them (incl. the static initializer).
 * Inflate only: output compression (Deflater) stays disabled via the FOP config.
 */
@Substitute
@TargetClass(className = "java.util.zip.Inflater")
public final class Inflater_Substitutions {

  private final PureJavaInflater impl;

  @Substitute public Inflater_Substitutions(boolean nowrap) { impl = new PureJavaInflater(nowrap); }
  @Substitute public Inflater_Substitutions() { this(false); }

  @Substitute public void setInput(byte[] b, int off, int len) { impl.setInput(b, off, len); }
  @Substitute public void setInput(byte[] b) { impl.setInput(b, 0, b.length); }
  @Substitute public void setInput(ByteBuffer b) { byte[] c = new byte[b.remaining()]; b.get(c); impl.setInput(c, 0, c.length); }
  @Substitute public void setDictionary(byte[] b, int off, int len) { impl.setDictionary(b, off, len); }
  @Substitute public void setDictionary(byte[] b) { impl.setDictionary(b, 0, b.length); }
  @Substitute public void setDictionary(ByteBuffer b) { byte[] c = new byte[b.remaining()]; b.get(c); impl.setDictionary(c, 0, c.length); }
  @Substitute public int getRemaining() { return impl.getRemaining(); }
  @Substitute public boolean needsInput() { return impl.needsInput(); }
  @Substitute public boolean needsDictionary() { return impl.needsDictionary(); }
  @Substitute public boolean finished() { return impl.finished(); }
  @Substitute boolean hasPendingOutput() { return impl.hasPendingOutput(); }
  @Substitute public int inflate(byte[] b, int off, int len) throws DataFormatException { return impl.inflate(b, off, len); }
  @Substitute public int inflate(byte[] b) throws DataFormatException { return impl.inflate(b, 0, b.length); }

  @Substitute
  public int inflate(ByteBuffer out) throws DataFormatException {
    byte[] tmp = new byte[out.remaining()];
    int n = impl.inflate(tmp, 0, tmp.length);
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
