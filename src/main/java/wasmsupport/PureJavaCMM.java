package wasmsupport;

import sun.java2d.cmm.CMMServiceProvider;
import sun.java2d.cmm.ColorTransform;
import sun.java2d.cmm.PCMM;
import sun.java2d.cmm.Profile;

import java.awt.color.CMMException;
import java.awt.color.ICC_Profile;
import java.util.Arrays;

/**
 * Pure-Java colour management module for the JDK's pluggable CMM hook ({@code -Dsun.java2d.cmm=wasmsupport.PureJavaCMM}).
 * The default module is LittleCMS (native C), which wasm cannot load. FOP needs ICC profiles mostly as data:
 * reading header fields and embedding the raw bytes into the PDF (sRGB output intent, image profiles). This module
 * keeps the raw profile bytes and parses the ICC header and tag table itself. Colour conversion between profiles
 * (ColorConvertOp, ICC_ColorSpace.toRGB on non-sRGB spaces) is not implemented and throws CMMException.
 */
public final class PureJavaCMM extends CMMServiceProvider {

  public static final String PROPERTY = "sun.java2d.cmm";

  /** Install as the JDK colour management module. Must run before the first ICC/ColorSpace use. */
  public static void install() {
    System.setProperty(PROPERTY, PureJavaCMM.class.getName());
  }

  public PureJavaCMM() {}

  @Override
  protected PCMM getModule() {
    return Module.INSTANCE;
  }

  static final class JavaProfile extends Profile {
    byte[] data;

    JavaProfile(byte[] data) {
      super(1L); // no native handle; any non-zero value keeps Profile's guards happy
      this.data = data;
    }
  }

  static final class Module implements PCMM {
    static final Module INSTANCE = new Module();
    private static final int HEADER_SIZE = 128;

    @Override
    public Profile loadProfile(byte[] data) {
      if (data == null || data.length < HEADER_SIZE + 4) throw new CMMException("Invalid profile data");
      long declared = u32(data, 0);
      if (declared < HEADER_SIZE + 4 || declared > data.length) throw new CMMException("Invalid profile size");
      return new JavaProfile(Arrays.copyOf(data, (int) declared));
    }

    @Override
    public byte[] getProfileData(Profile p) {
      return profile(p).data.clone();
    }

    @Override
    public byte[] getTagData(Profile p, int tagSignature) {
      byte[] d = profile(p).data;
      if (tagSignature == ICC_Profile.icSigHead) return Arrays.copyOf(d, HEADER_SIZE);
      int[] entry = findTag(d, tagSignature);
      if (entry == null) throw new CMMException("ICC profile tag not found");
      return Arrays.copyOfRange(d, entry[0], entry[0] + entry[1]);
    }

    @Override
    public void setTagData(Profile p, int tagSignature, byte[] data) {
      JavaProfile jp = profile(p);
      if (tagSignature == ICC_Profile.icSigHead) {
        if (data == null || data.length != HEADER_SIZE) throw new IllegalArgumentException("Invalid header");
        byte[] copy = jp.data.clone();
        System.arraycopy(data, 0, copy, 0, HEADER_SIZE);
        writeU32(copy, 0, copy.length); // size field stays authoritative
        jp.data = copy;
        return;
      }
      throw new CMMException("Modifying ICC profile tags is not supported by PureJavaCMM");
    }

    @Override
    public ColorTransform createTransform(int renderingIntent, ICC_Profile... profiles) {
      throw new CMMException("Colour conversion between ICC profiles is not supported in the wasm build");
    }

    private static JavaProfile profile(Profile p) {
      if (p instanceof JavaProfile jp) return jp;
      // null: ICC_Profile could not load a built-in profile (e.g. sun/java2d/cmm/profiles/*.pf not in the image)
      throw new CMMException(p == null ? "ICC profile data unavailable" : "Not a PureJavaCMM profile: " + p.getClass());
    }

    /** @return {offset, size} of the tag or null */
    private static int[] findTag(byte[] d, int sig) {
      long count = u32(d, HEADER_SIZE);
      for (long i = 0; i < count; i++) {
        int e = HEADER_SIZE + 4 + (int) i * 12;
        if (e + 12 > d.length) break;
        if ((int) u32(d, e) == sig) {
          long off = u32(d, e + 4), size = u32(d, e + 8);
          if (off + size > d.length) throw new CMMException("Corrupt ICC tag table");
          return new int[]{(int) off, (int) size};
        }
      }
      return null;
    }

    private static long u32(byte[] d, int o) {
      return ((d[o] & 0xffL) << 24) | ((d[o + 1] & 0xffL) << 16) | ((d[o + 2] & 0xffL) << 8) | (d[o + 3] & 0xffL);
    }

    private static void writeU32(byte[] d, int o, long v) {
      d[o] = (byte) (v >>> 24); d[o + 1] = (byte) (v >>> 16); d[o + 2] = (byte) (v >>> 8); d[o + 3] = (byte) v;
    }
  }
}
