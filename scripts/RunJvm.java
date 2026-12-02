// JVM reference harness: same virtual FS mapping as scripts/run-wasm.cjs.
// Run: java -cp target/classes:$(cat target/cp.txt) scripts/RunJvm.java
import java.nio.charset.StandardCharsets;
import java.nio.file.*;

public class RunJvm {
  public static void main(String[] args) throws Exception {
    var impl = new FopImpl();
    var files = Files.walk(Path.of("examples")).filter(Files::isRegularFile)
        .filter(p -> !p.toString().matches(".*-(js|jvm)\\.pdf$")).toList();
    for (Path p : files) {
      var s = new String(Files.readAllBytes(p), StandardCharsets.ISO_8859_1);
      impl.setFile("file:///" + p, s);
      impl.setFile("file:///" + p.toString().replaceFirst("^examples/", ""), s);
    }
    for (Path p : files) {
      if (!p.toString().endsWith(".fo") || (args.length > 0 && !p.toString().contains(args[0]))) continue;
      var out = Path.of(p.toString().replaceAll("\\.fo$", "-jvm.pdf"));
      try {
        Files.write(out, impl.transform("file:///" + p, "file:///examples/config.xconf"));
        System.out.println("OK   " + p);
      } catch (Throwable e) { System.out.println("FAIL " + p + ": " + e); }
    }
  }
}
