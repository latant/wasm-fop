package wasmsupport;

import org.junit.jupiter.api.Test;

import java.io.ByteArrayOutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Random;
import java.util.zip.Deflater;
import java.util.zip.Inflater;

import static org.junit.jupiter.api.Assertions.*;

class PureJavaInflaterTest {

  static byte[] deflate(byte[] data, boolean nowrap, int level) {
    var d = new Deflater(level, nowrap);
    d.setInput(data);
    d.finish();
    var out = new ByteArrayOutputStream();
    var buf = new byte[4096];
    while (!d.finished()) out.write(buf, 0, d.deflate(buf));
    d.end();
    return out.toByteArray();
  }

  /** Expected: JDK InflaterInputStream. Actual: PureJavaInflater driven exactly like InflaterInputStream.read/fill. */
  static void assertSameAsJdk(byte[] compressed, boolean nowrap, int inChunk, int outChunk) throws Exception {
    byte[] expected;
    var jdk = new Inflater(nowrap);
    try (var in = new java.util.zip.InflaterInputStream(new ChunkedInput(compressed, inChunk), jdk, inChunk)) {
      expected = in.readAllBytes();
    }
    var ours = new PureJavaInflater(nowrap);
    var out = new ByteArrayOutputStream();
    var buf = new byte[outChunk];
    int pos = 0;
    while (true) {
      int n;
      while ((n = ours.inflate(buf, 0, buf.length)) == 0) {
        if (ours.finished() || ours.needsDictionary()) break;
        if (ours.needsInput() && !ours.hasPendingOutput()) {
          if (pos >= compressed.length) throw new java.io.EOFException("Unexpected end of ZLIB input stream");
          int len = Math.min(inChunk, compressed.length - pos);
          ours.setInput(compressed, pos, len);
          pos += len;
        }
      }
      if (n == 0) break;
      out.write(buf, 0, n);
    }
    assertArrayEquals(expected, out.toByteArray());
    assertEquals(jdk.getBytesWritten(), ours.getBytesWritten());
    if (!nowrap) assertEquals(jdk.getAdler(), ours.getAdler());
  }

  /** InputStream returning at most `chunk` bytes per read, like a slow network/stream. */
  static final class ChunkedInput extends java.io.InputStream {
    private final byte[] d; private final int chunk; private int p;
    ChunkedInput(byte[] d, int chunk) { this.d = d; this.chunk = chunk; }
    @Override public int read() { return p < d.length ? d[p++] & 0xff : -1; }
    @Override public int read(byte[] b, int off, int len) {
      if (p >= d.length) return -1;
      int n = Math.min(Math.min(len, chunk), d.length - p);
      System.arraycopy(d, p, b, off, n); p += n; return n;
    }
  }

  @Test
  void matchesJdkOnRandomAndTextData() throws Exception {
    var rnd = new Random(42);
    for (int size : new int[]{0, 1, 100, 65_536, 300_000}) {
      var data = new byte[size];
      for (int i = 0; i < size; i++) data[i] = (byte) (rnd.nextInt(8) == 0 ? rnd.nextInt() : 'a' + (i % 13));
      for (boolean nowrap : new boolean[]{false, true}) {
        for (int level : new int[]{0, 1, 9}) {
          var c = deflate(data, nowrap, level);
          assertSameAsJdk(c, nowrap, 7, 13);
          assertSameAsJdk(c, nowrap, 8192, 512);
          assertSameAsJdk(c, nowrap, c.length + 1, 1 << 20);
        }
      }
    }
  }

  @Test
  void matchesJdkOnExamplePngIdat() throws Exception {
    // concatenated IDAT chunks of a real PNG = one zlib stream
    var png = Files.readAllBytes(Path.of("examples/graphics/asf-logo.png"));
    var idat = new ByteArrayOutputStream();
    for (int p = 8; p < png.length; ) {
      int len = ((png[p] & 0xff) << 24) | ((png[p + 1] & 0xff) << 16) | ((png[p + 2] & 0xff) << 8) | (png[p + 3] & 0xff);
      var type = new String(png, p + 4, 4, java.nio.charset.StandardCharsets.US_ASCII);
      if (type.equals("IDAT")) idat.write(png, p + 8, len);
      p += 12 + len;
    }
    assertTrue(idat.size() > 0);
    assertSameAsJdk(idat.toByteArray(), false, 1000, 4096);
  }

  @Test
  void corruptDataThrows() {
    var ours = new PureJavaInflater(false);
    ours.setInput(new byte[]{1, 2, 3, 4, 5, 6}, 0, 6);
    assertThrows(java.util.zip.DataFormatException.class, () -> ours.inflate(new byte[100], 0, 100));
  }
}
