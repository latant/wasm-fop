import org.graalvm.webimage.api.JS;
import org.graalvm.webimage.api.JSObject;
import org.graalvm.webimage.api.JSString;
import wasmsupport.Json;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.function.Consumer;
import java.util.logging.Level;
import java.util.logging.Logger;

/**
 * Wasm entry point. Registers the callbacks the JS wrapper (build.js) calls. Nothing is thrown across the boundary:
 * every callback reports failures as a JSON error payload in FOP_ERROR, and the wrapper turns it into a FopError.
 */
public final class FopMain {

  @JS.Coerce @JS("FOP_RESULT = res;") static native void setResult(String res);
  @JS.Coerce @JS("FOP_ERROR = err;") static native void setError(String err);
  @JS.Coerce @JS("FOP_EVENTS = ev;") static native void setEvents(String ev);
  @JS.Coerce @JS("FOP_FILE_SETTER = func;") static native void setFileSetter(Consumer<JSObject> func);
  @JS.Coerce @JS("FOP_FILE_REMOVER = func;") static native void setFileRemover(Consumer<JSString> func);
  @JS.Coerce @JS("FOP_FILES_CLEARER = func;") static native void setFilesClearer(Runnable func);
  @JS.Coerce @JS("FOP_TRANSFORMER = func;") static native void setTransformer(Consumer<JSObject> func);
  @JS.Coerce @JS("FOP_LOG_LEVEL_SETTER = func;") static native void setLogLevelSetter(Consumer<JSString> func);

  static final FopImpl impl = new FopImpl();
  /** FOP appends "(See position line:column)" or prefixes "systemId:line:column:" to its messages. */
  static final java.util.regex.Pattern POSITION =
    java.util.regex.Pattern.compile("\\(See position (\\d+):(\\d+)\\)|:(\\d+):(\\d+): ");

  /** {line, column} parsed from a FOP message, or {-1, -1}. */
  static int[] position(String message) {
    if (message == null) return new int[]{-1, -1};
    var m = POSITION.matcher(message);
    while (m.find()) {
      int l = Integer.parseInt(m.group(1) != null ? m.group(1) : m.group(3));
      int c = Integer.parseInt(m.group(2) != null ? m.group(2) : m.group(4));
      if (l > 0) return new int[]{l, c};
    }
    return new int[]{-1, -1};
  }

  public static void main(String[] args) {
    // LittleCMS (native) is unavailable in wasm; use the pure-Java colour management module instead.
    wasmsupport.PureJavaCMM.install();
    // Otherwise the default time zone is the one of the machine that *built* the image, so PDF dates would
    // depend on the build host. UTC is unambiguous and makes builds from any platform produce the same output.
    java.util.TimeZone.setDefault(java.util.TimeZone.getTimeZone("UTC"));
    setLogLevel("off");

    setFilesClearer(() -> guarded(impl::clearFiles));
    setFileRemover(key -> guarded(() -> impl.removeFile(key.asString())));
    setFileSetter(file -> guarded(() -> {
      var name = (JSString) file.get("name");
      var content = (JSString) file.get("content");
      impl.setFile(name.asString(), content.asString());
    }));
    setTransformer(opts -> {
      guarded(() -> {
        var input = (JSString) opts.get("input");
        var config = (JSString) opts.get("config");
        var output = impl.transform(input.asString(), config.asString());
        setResult(new String(output, StandardCharsets.ISO_8859_1));
      });
      setEvents(eventsJson(impl.lastEvents()));
    });
    setLogLevelSetter(level -> guarded(() -> setLogLevel(level.asString())));
  }

  /** off | error | warn | info | debug (debug also prints the stack trace behind each error event). */
  static void setLogLevel(String level) {
    var jul = switch (level) {
      case "off" -> Level.OFF;
      case "error" -> Level.SEVERE;
      case "warn" -> Level.WARNING;
      case "info", "debug" -> Level.INFO;
      default -> throw new IllegalArgumentException("Unknown log level '" + level + "' (off, error, warn, info, debug)");
    };
    Logger.getLogger("").setLevel(jul);
    impl.printEventStackTraces = level.equals("debug");
  }

  static void guarded(ThrowingRunnable r) {
    try {
      r.run();
    } catch (Throwable e) {
      if (impl.printEventStackTraces) e.printStackTrace(System.err);
      setError(errorJson(e));
    }
  }

  /**
   * {"type", "message", "line", "column", "causes": [{"type", "message"}...]}. "message"/"type" come from the most
   * specific exception in the cause chain that has a message (wrappers like TransformerException mostly repeat it).
   */
  static String errorJson(Throwable e) {
    List<Throwable> chain = new ArrayList<>();
    var seen = new IdentityHashMap<Throwable, Boolean>();
    for (Throwable t = e; t != null && seen.put(t, true) == null; t = t.getCause()) chain.add(t);
    Throwable best = chain.get(0);
    for (Throwable t : chain) if (t.getMessage() != null && !t.getMessage().isBlank()) best = t;
    int line = -1, column = -1;
    for (Throwable t : chain) {
      if (t instanceof org.xml.sax.SAXParseException p && p.getLineNumber() > 0) {
        line = p.getLineNumber(); column = p.getColumnNumber(); break;
      }
      int[] pos = position(t.getMessage());
      if (pos[0] > 0) {
        line = pos[0]; column = pos[1]; break;
      }
    }
    var causes = new StringBuilder("[");
    for (int i = 0; i < chain.size(); i++) {
      if (i > 0) causes.append(',');
      causes.append("{\"type\":").append(Json.quote(chain.get(i).getClass().getName()))
        .append(",\"message\":").append(Json.quote(chain.get(i).getMessage())).append('}');
    }
    causes.append(']');
    String message = best.getMessage() != null ? best.getMessage() : best.getClass().getName();
    return "{\"type\":" + Json.quote(best.getClass().getName())
      + ",\"message\":" + Json.quote(message)
      + ",\"line\":" + line + ",\"column\":" + column
      + ",\"causes\":" + causes + "}";
  }

  static String eventsJson(List<FopImpl.Event> events) {
    var b = new StringBuilder("[");
    for (int i = 0; i < events.size(); i++) {
      var ev = events.get(i);
      if (i > 0) b.append(',');
      b.append("{\"severity\":").append(Json.quote(ev.severity()))
        .append(",\"id\":").append(Json.quote(ev.id()))
        .append(",\"message\":").append(Json.quote(ev.message()));
      int[] pos = ev.cause() instanceof org.xml.sax.SAXParseException p
        ? new int[]{p.getLineNumber(), p.getColumnNumber()} : position(ev.message());
      b.append(",\"line\":").append(pos[0] > 0 ? String.valueOf(pos[0]) : "null")
        .append(",\"column\":").append(pos[0] > 0 ? String.valueOf(pos[1]) : "null")
        .append(",\"cause\":").append(ev.cause() == null ? "null" : Json.quote(ev.cause().toString()))
        .append('}');
    }
    return b.append(']').toString();
  }

  @FunctionalInterface
  interface ThrowingRunnable {
    void run() throws Throwable;
  }
}
