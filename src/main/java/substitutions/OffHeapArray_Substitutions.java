package substitutions;

import com.oracle.svm.core.annotate.Alias;
import com.oracle.svm.core.annotate.Substitute;
import com.oracle.svm.core.annotate.TargetClass;
import com.oracle.svm.core.annotate.TargetElement;

/**
 * Marlin (the Java2D rasterizer) eagerly allocates off-heap buffers when a RendererContext is created.
 * Web Image (WasmGC) has no unmanaged memory ("UnmanagedMemorySupport.malloc not supported").
 * FOP/Batik only need Marlin's *stroker* (BasicStroke.createStrokedShape for SVG strokes), which works
 * on Java arrays. So the off-heap buffers are never allocated; anything that would really rasterize
 * (grow/clear an off-heap buffer) fails loudly instead of touching a bogus address.
 * MarlinCache's static alpha map is built at image build time (see pom.xml --initialize-at-build-time).
 */
@TargetClass(className = "sun.java2d.marlin.OffHeapArray")
final class OffHeapArray_Substitutions {

  @Alias long address;
  @Alias long length;
  @Alias int used;

  @Substitute
  @TargetElement(name = TargetElement.CONSTRUCTOR_NAME)
  void constructor(Object parent, long len) {
    this.address = 0L;
    this.length = len;
    this.used = 0;
  }

  @Substitute
  void resize(long len) {
    throw new UnsupportedOperationException("Java2D rasterization (Marlin) is not supported in wasm");
  }

  @Substitute
  void free() {
    this.address = 0L;
  }

  @Substitute
  void fill(byte val) {
    throw new UnsupportedOperationException("Java2D rasterization (Marlin) is not supported in wasm");
  }
}
