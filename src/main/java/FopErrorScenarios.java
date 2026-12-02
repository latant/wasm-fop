import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * Exercises FOP's error and event paths on the JVM (malformed XML, invalid FO, missing resources, external
 * entities) so scripts/gen-metadata.sh can record the reflection/proxy metadata those paths need in wasm.
 * Mirrors test/api.test.js. Expected to report failures; it only must not crash.
 */
public class FopErrorScenarios {
  static String fo(String body, String doctype) {
    return "<?xml version=\"1.0\"?>" + doctype
      + "<fo:root xmlns:fo=\"http://www.w3.org/1999/XSL/Format\"><fo:layout-master-set>"
      + "<fo:simple-page-master master-name=\"p\" page-width=\"10cm\" page-height=\"10cm\"><fo:region-body/>"
      + "</fo:simple-page-master></fo:layout-master-set><fo:page-sequence master-reference=\"p\">"
      + "<fo:flow flow-name=\"xsl-region-body\">" + body + "</fo:flow></fo:page-sequence></fo:root>";
  }

  public static void main(String[] args) throws Exception {
    var impl = new FopImpl();
    var latin1 = StandardCharsets.ISO_8859_1;
    impl.setFile("file:///config.xconf", new String(Files.readAllBytes(Path.of("examples/config.xconf")), latin1));
    String[][] cases = {
      {"malformed", "<?xml version=\"1.0\"?>\n<fo:root xmlns:fo=\"http://www.w3.org/1999/XSL/Format\">\n  <oops>\n</fo:root>"},
      {"invalid-fo", fo("<fo:flow flow-name=\"x\"/>", "")},
      {"invalid-property", fo("<fo:block font-size=\"huge\">x</fo:block>", "")},
      {"missing-image", fo("<fo:block><fo:external-graphic src=\"file:///graphics/missing.png\"/></fo:block>", "")},
      {"external-entity", fo("<fo:block>&ext;</fo:block>", "<!DOCTYPE fo:root [<!ENTITY ext SYSTEM \"file:///etc/passwd\">]>")},
      {"unknown-font", fo("<fo:block font-family=\"NoSuchFont\">x</fo:block>", "")},
      {"overflow", fo("<fo:block-container height=\"1cm\" overflow=\"error-if-overflow\"><fo:block>a</fo:block>"
        + "<fo:block>b</fo:block><fo:block>c</fo:block><fo:block>d</fo:block></fo:block-container>", "")},
    };
    for (var c : cases) {
      impl.setFile("file:///t.fo", c[1]);
      try {
        impl.transform("file:///t.fo", "file:///config.xconf");
        System.out.println(c[0] + ": rendered, events " + impl.lastEvents().stream().map(FopImpl.Event::id).toList());
      } catch (Exception e) {
        System.out.println(c[0] + ": " + e);
      }
    }
    try {
      impl.transform("file:///missing.fo", "file:///config.xconf");
    } catch (Exception e) {
      System.out.println("missing-input: " + e);
    }
  }
}
