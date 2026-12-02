import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * JVM reference harness. Mirrors test.js exactly: every file under examples/ is registered under
 * file:///&lt;path relative to examples/&gt; (so file:///graphics/fop.jpg, file:///config.xconf, ...),
 * then every *.fo is rendered to *-jvm.pdf. Optional arg: substring filter on the .fo path.
 */
public class FopJavaMain {
  public static void main(String[] args) throws Exception {
    var root = Path.of("examples");
    var impl = new FopImpl();
    var files = Files.walk(root).filter(Files::isRegularFile)
      .filter(p -> !p.toString().endsWith(".pdf")).sorted().toList();
    for (Path p : files) {
      impl.setFile(uri(root, p), new String(Files.readAllBytes(p), StandardCharsets.ISO_8859_1));
    }
    int failed = 0;
    for (Path p : files) {
      if (!p.toString().endsWith(".fo") || (args.length > 0 && !p.toString().contains(args[0]))) continue;
      var out = Path.of(p.toString().replaceAll("\\.fo$", "-jvm.pdf"));
      long t = System.currentTimeMillis();
      try {
        Files.write(out, impl.transform(uri(root, p), "file:///config.xconf"));
        System.out.println("OK   " + p + " " + (System.currentTimeMillis() - t) + "ms");
      } catch (Throwable e) {
        failed++;
        System.out.println("FAIL " + p + ": " + e);
      }
    }
    if (failed > 0) System.exit(1);
  }

  static String uri(Path root, Path p) {
    return "file:///" + root.relativize(p).toString().replace('\\', '/');
  }
}
