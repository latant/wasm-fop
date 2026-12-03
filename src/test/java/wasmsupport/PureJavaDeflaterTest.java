package wasmsupport;

import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Random;
import java.util.zip.Deflater;
import java.util.zip.Inflater;

import static org.junit.jupiter.api.Assertions.*;

/**
 * PureJavaDeflater against the JDK: driven like java.util.zip.DeflaterOutputStream (write in chunks, optional
 * SYNC_FLUSH, finish), the output must inflate to the input with the JDK's Inflater, and it should be byte-identical
 * to the JDK's native zlib for the same level (jzlib is a port of zlib; reported, not required).
 */
class PureJavaDeflaterTest {

  interface Def {
    void setInput(byte[] b, int off, int len); boolean needsInput(); void finish(); boolean finished();
    int deflate(byte[] b, int off, int len, int flush); long getBytesRead(); long getBytesWritten(); void end();
  }

  static Def jdk(int level, boolean nowrap) {
    var d = new Deflater(level, nowrap);
    return new Def() {
      public void setInput(byte[] b, int off, int len) { d.setInput(b, off, len); }
      public boolean needsInput() { return d.needsInput(); }
      public void finish() { d.finish(); }
      public boolean finished() { return d.finished(); }
      public int deflate(byte[] b, int off, int len, int flush) { return d.deflate(b, off, len, flush); }
      public long getBytesRead() { return d.getBytesRead(); }
      public long getBytesWritten() { return d.getBytesWritten(); }
      public void end() { d.end(); }
    };
  }

  static Def ours(int level, boolean nowrap) {
    var d = new PureJavaDeflater(level, nowrap);
    return new Def() {
      public void setInput(byte[] b, int off, int len) { d.setInput(b, off, len); }
      public boolean needsInput() { return d.needsInput(); }
      public void finish() { d.finish(); }
      public boolean finished() { return d.finished(); }
      public int deflate(byte[] b, int off, int len, int flush) { return d.deflate(b, off, len, flush); }
      public long getBytesRead() { return d.getBytesRead(); }
      public long getBytesWritten() { return d.getBytesWritten(); }
      public void end() { d.end(); }
    };
  }

  /** The DeflaterOutputStream algorithm: write(), optional flush(SYNC_FLUSH) after each chunk, finish(). */
  static byte[] compress(Def d, byte[] data, int inChunk, int outChunk, boolean syncFlush) {
    var out = new ByteArrayOutputStream();
    var buf = new byte[outChunk];
    for (int pos = 0; pos < data.length; pos += inChunk) {
      d.setInput(data, pos, Math.min(inChunk, data.length - pos));
      while (!d.needsInput()) { int n = d.deflate(buf, 0, buf.length, 0); out.write(buf, 0, n); }
      if (syncFlush) { int n; while ((n = d.deflate(buf, 0, buf.length, 2)) > 0) { out.write(buf, 0, n); if (n < buf.length) break; } }
    }
    d.finish();
    while (!d.finished()) { int n = d.deflate(buf, 0, buf.length, 0); out.write(buf, 0, n); }
    assertEquals(data.length, d.getBytesRead());
    assertEquals(out.size(), d.getBytesWritten());
    d.end();
    return out.toByteArray();
  }

  static byte[] inflate(byte[] compressed, boolean nowrap, int expectedLength) throws Exception {
    var inf = new Inflater(nowrap);
    inf.setInput(compressed);
    var result = new byte[expectedLength + 16];
    int n = 0;
    while (!inf.finished()) {
      int k = inf.inflate(result, n, result.length - n);
      if (k == 0 && (inf.needsInput() || inf.needsDictionary())) break;
      n += k;
    }
    assertTrue(inf.finished(), "stream must be complete");
    inf.end();
    return java.util.Arrays.copyOf(result, n);
  }

  static byte[][] inputs() throws Exception {
    var rnd = new Random(42);
    byte[] random = new byte[200_000]; rnd.nextBytes(random);
    byte[] text = Files.readAllBytes(Path.of("examples/tables/borders.fo"));
    byte[] font = Files.readAllBytes(Path.of("examples/Roboto.ttf"));
    byte[] repetitive = "BT /F1 12 Tf 72 712 Td (Hello) Tj ET\n".repeat(5000).getBytes();
    return new byte[][] { new byte[0], new byte[] { 1 }, text, font, random, repetitive };
  }

  @Test
  void roundTripsAndMatchesJdk() throws Exception {
    int identical = 0, total = 0;
    for (byte[] data : inputs()) {
      for (boolean nowrap : new boolean[] { false, true }) {
        for (int level : new int[] { -1, 1, 6, 9 }) {
          for (int[] chunks : new int[][] { { 512, 512 }, { 1 << 16, 8192 }, { 7, 31 } }) {
            for (boolean sync : new boolean[] { false, true }) {
              if (chunks[0] == 7 && data.length > 50_000) continue; // byte-sized chunks: small inputs only
              byte[] ourOut = compress(ours(level, nowrap), data, chunks[0], chunks[1], sync);
              assertArrayEquals(data, inflate(ourOut, nowrap, data.length),
                () -> "round trip, level " + level + ", nowrap " + nowrap + ", chunks " + chunks[0] + "/" + chunks[1]);
              byte[] jdkOut = compress(jdk(level, nowrap), data, chunks[0], chunks[1], sync);
              total++;
              if (java.util.Arrays.equals(ourOut, jdkOut)) identical++;
            }
          }
        }
      }
    }
    System.out.println("PureJavaDeflater: " + identical + "/" + total + " outputs byte-identical to the JDK's zlib");
  }

  @Test
  void levelChangeAndReset() throws Exception {
    byte[] data = inputs()[2];
    var d = new PureJavaDeflater(1, false);
    var out = new ByteArrayOutputStream();
    var buf = new byte[1024];
    d.setInput(data, 0, data.length / 2);
    while (!d.needsInput()) out.write(buf, 0, d.deflate(buf, 0, buf.length, 0));
    d.setLevel(9);
    d.setInput(data, data.length / 2, data.length - data.length / 2);
    while (!d.needsInput()) out.write(buf, 0, d.deflate(buf, 0, buf.length, 0));
    d.finish();
    while (!d.finished()) out.write(buf, 0, d.deflate(buf, 0, buf.length, 0));
    assertArrayEquals(data, inflate(out.toByteArray(), false, data.length));
    d.reset();
    assertFalse(d.finished());
    assertEquals(0, d.getBytesRead());
    d.end();
    assertThrows(NullPointerException.class, () -> d.deflate(buf, 0, 1, 0));
  }
}
