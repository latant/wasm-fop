package substitutions;

import com.oracle.svm.core.annotate.Substitute;
import com.oracle.svm.core.annotate.TargetClass;

/**
 * AWT image/geometry classes call a native {@code initIDs()} in their static initializer to cache JNI field IDs.
 * There is no JNI in wasm, and these classes are used from pure-Java paths only (ImageIO decoding, rasters, geometry),
 * so caching is unnecessary. Any other native method of these classes still fails loudly with LinkageError.
 */
final class AwtInitIDs_Substitutions {

  @TargetClass(className = "java.awt.Dimension")
  static final class Target_Dimension {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "java.awt.Insets")
  static final class Target_Insets {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "java.awt.FontMetrics")
  static final class Target_FontMetrics {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "java.awt.image.IndexColorModel")
  static final class Target_IndexColorModel {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "java.awt.image.Kernel")
  static final class Target_Kernel {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "sun.awt.image.ByteComponentRaster")
  static final class Target_ByteComponentRaster {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "sun.awt.image.BytePackedRaster")
  static final class Target_BytePackedRaster {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "sun.awt.image.ShortComponentRaster")
  static final class Target_ShortComponentRaster {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "sun.awt.image.ImageRepresentation")
  static final class Target_ImageRepresentation {
    @Substitute
    private static void initIDs() {}
  }

  @TargetClass(className = "sun.java2d.pipe.ShapeSpanIterator")
  static final class Target_ShapeSpanIterator {
    @Substitute
    private static void initIDs() {}
  }
}
