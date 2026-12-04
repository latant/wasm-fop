// Parses XSL-FO files with the JDK's SAX parser (the same parser family FOP uses: entities and CDATA resolved,
// comments dropped) and prints their element trees as JSON, for scripts/template-examples.js:
//   java scripts/FoToJson.java examples/a.fo examples/b.fo ... > target/fo-trees.json
// Output: { "<path>": node }, node = { "n": qName, "a": [[name, value], ...], "c": [node | "text", ...] }.
// Namespace-unaware on purpose: qNames and xmlns declarations come through exactly as written.
import java.io.File;
import java.util.ArrayDeque;
import java.util.Deque;
import javax.xml.XMLConstants;
import javax.xml.parsers.SAXParserFactory;
import org.xml.sax.Attributes;
import org.xml.sax.InputSource;
import org.xml.sax.SAXException;
import org.xml.sax.helpers.DefaultHandler;

public class FoToJson {
  static void str(StringBuilder out, String s) {
    out.append('"');
    for (int i = 0; i < s.length(); i++) {
      char c = s.charAt(i);
      switch (c) {
        case '"' -> out.append("\\\"");
        case '\\' -> out.append("\\\\");
        case '\n' -> out.append("\\n");
        case '\r' -> out.append("\\r");
        case '\t' -> out.append("\\t");
        default -> {
          // everything outside printable ASCII as \\uXXXX: stdout's encoding follows the locale (POSIX in containers)
          if (c < 0x20 || c >= 0x7f) out.append(String.format("\\u%04x", (int) c));
          else out.append(c);
        }
      }
    }
    out.append('"');
  }

  public static void main(String[] args) throws Exception {
    SAXParserFactory factory = SAXParserFactory.newInstance();
    factory.setNamespaceAware(false);
    factory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
    StringBuilder out = new StringBuilder("{");
    for (int f = 0; f < args.length; f++) {
      if (f > 0) out.append(",\n");
      str(out, args[f]);
      out.append(':');
      var reader = factory.newSAXParser().getXMLReader();
      reader.setEntityResolver((publicId, systemId) -> { throw new SAXException("external entity " + systemId); });
      reader.setContentHandler(new DefaultHandler() {
        final Deque<boolean[]> hasChildren = new ArrayDeque<>(); // per open element: wrote a child yet?
        final StringBuilder text = new StringBuilder();

        void flushText() {
          if (text.length() == 0) return;
          separator();
          str(out, text.toString());
          text.setLength(0);
        }

        void separator() {
          boolean[] h = hasChildren.peek();
          if (h == null) return;
          if (h[0]) out.append(',');
          h[0] = true;
        }

        @Override public void startElement(String uri, String localName, String qName, Attributes atts) {
          flushText();
          separator();
          out.append("{\"n\":");
          str(out, qName);
          out.append(",\"a\":[");
          for (int i = 0; i < atts.getLength(); i++) {
            if (i > 0) out.append(',');
            out.append('[');
            str(out, atts.getQName(i));
            out.append(',');
            str(out, atts.getValue(i));
            out.append(']');
          }
          out.append("],\"c\":[");
          hasChildren.push(new boolean[] { false });
        }

        @Override public void endElement(String uri, String localName, String qName) {
          flushText();
          hasChildren.pop();
          out.append("]}");
        }

        @Override public void characters(char[] ch, int start, int length) {
          if (!hasChildren.isEmpty()) text.append(ch, start, length); // whitespace outside the root is not content
        }
      });
      reader.parse(new InputSource(new File(args[f]).toURI().toString()));
    }
    System.out.println(out.append('}'));
  }
}
