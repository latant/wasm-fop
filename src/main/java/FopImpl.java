import org.apache.fop.apps.FopConfParser;
import org.apache.fop.apps.MimeConstants;
import org.apache.xmlgraphics.io.Resource;
import org.apache.xmlgraphics.io.ResourceResolver;
import org.xml.sax.InputSource;

import javax.imageio.ImageIO;
import javax.xml.XMLConstants;
import javax.xml.parsers.SAXParserFactory;
import javax.xml.transform.TransformerFactory;
import javax.xml.transform.sax.SAXSource;
import javax.xml.transform.sax.SAXResult;
import java.io.*;
import java.net.URI;
import java.net.URISyntaxException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;

public class FopImpl {
  static {
    // ImageIO's default disk cache needs a writable RandomAccessFile, which Web Image does not support.
    // All inputs are in memory anyway.
    ImageIO.setUseCache(false);
  }

  private final Map<URI, byte[]> files = new HashMap<>();

  /** A warning or error reported while rendering (FOP event, XML parser warning, ignored external entity). */
  record Event(String severity, String id, String message, Throwable cause) {}

  private final List<Event> events = new ArrayList<>();
  /** When true, the exception behind each error event is also printed to stderr (debugging). */
  boolean printEventStackTraces = false;

  /** Events of the last {@link #transform} call, in order. */
  List<Event> lastEvents() {
    return List.copyOf(events);
  }

  void clearFiles() {
    files.clear();
  }

  void removeFile(String uri) throws URISyntaxException {
    files.remove(new URI(uri));
  }

  void setFile(String uri, String content) throws URISyntaxException {
    if (content == null) {
      files.remove(new URI(uri));
    } else {
      files.put(new URI(uri), content.getBytes(StandardCharsets.ISO_8859_1));
    }
  }

  byte[] transform(String inputUri, String configUri) throws Exception {
    events.clear();
    var inputBytes = files.get(new URI(inputUri));
    if (inputBytes == null) throw new FileNotFoundException("Input document not registered: " + inputUri);
    var configBytes = files.get(new URI(configUri));
    if (configBytes == null) throw new FileNotFoundException("Configuration not registered: " + configUri);
    try (var input = new ByteArrayInputStream(inputBytes)) {
      try (var output = new ByteArrayOutputStream()) {
        doTransform(input, inputUri, output, configBytes);
        output.flush();
        return output.toByteArray();
      }
    }
  }

  private void doTransform(InputStream input, String inputUri, OutputStream output, byte[] configXmlBytes) throws Exception {
    var transformerFactory = TransformerFactory.newInstance();
    transformerFactory.setAttribute(XMLConstants.ACCESS_EXTERNAL_DTD, "");
    transformerFactory.setAttribute(XMLConstants.ACCESS_EXTERNAL_SCHEMA, "");
    transformerFactory.setAttribute(XMLConstants.ACCESS_EXTERNAL_STYLESHEET, "");
    transformerFactory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
//    transformerFactory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
//    transformerFactory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
//    transformerFactory.setFeature("http://xml.org/sax/features/external-general-entities", false);
    var transformer = transformerFactory.newTransformer();

    // Stream the input with SAX (not via a DOM) so FOP gets a Locator: errors and events then carry real
    // line/column positions instead of "position 0:0".
    var saxFactory = SAXParserFactory.newInstance();
    saxFactory.setNamespaceAware(true);
    saxFactory.setFeature(XMLConstants.FEATURE_SECURE_PROCESSING, true);
    var reader = saxFactory.newSAXParser().getXMLReader();
    reader.setEntityResolver((publicId, systemId) -> {
      events.add(new Event("WARN", "xml.externalEntityIgnored",
        "External entity not loaded (XML is structure only): " + (systemId != null ? systemId : publicId), null));
      return new InputSource(new StringReader(""));
    });
    // Default handler prints "[Fatal Error] ..." to stderr; report through exceptions/events instead.
    reader.setErrorHandler(new org.xml.sax.ErrorHandler() {
      public void warning(org.xml.sax.SAXParseException e) {
        events.add(new Event("WARN", "xml.warning", describe(e), e));
      }
      public void error(org.xml.sax.SAXParseException e) throws org.xml.sax.SAXException { throw e; }
      public void fatalError(org.xml.sax.SAXParseException e) throws org.xml.sax.SAXException { throw e; }
    });

    var resourceResolver = createResourceResolver();
    // Base file:/// so relative URIs in the config resolve to the same keys setFile uses for bare names (a <base>
    // in the config still wins).
    var parser = new FopConfParser(new ByteArrayInputStream(configXmlBytes), new URI("file:///"), resourceResolver);
    var fopFactorBuilder = parser.getFopFactoryBuilder();
    fopFactorBuilder.setPreferRenderer(true);
    fopFactorBuilder.setStrictFOValidation(false);
    fopFactorBuilder.setTargetResolution(300);

    var fopFactory = fopFactorBuilder.build();
    // No disk to cache font metrics on (and the cache needs Java serialization): always off, whatever the config says.
    fopFactory.getFontManager().disableFontCache();

    var foUserAgent = fopFactory.newFOUserAgent();
    // FOP reports many failures (e.g. an image that cannot be decoded) as events and keeps going, so the PDF
    // silently misses content. Collect warnings and errors so callers can see (or fail on) them.
    foUserAgent.getEventBroadcaster().addEventListener(event -> {
      var severity = event.getSeverity();
      if (severity == org.apache.fop.events.model.EventSeverity.INFO) return;
      Throwable cause = null;
      for (var param : event.getParams().values()) {
        if (param instanceof Throwable t) cause = t;
      }
      String message;
      try {
        message = org.apache.fop.events.EventFormatter.format(event);
      } catch (RuntimeException e) {
        message = event.getEventID();
      }
      events.add(new Event(severity.getName().toUpperCase(java.util.Locale.ROOT), event.getEventID(), message, cause));
      if (printEventStackTraces && cause != null) {
        System.err.println("FOP event " + event.getEventID() + " caused by:");
        cause.printStackTrace(System.err);
      }
    });

    var fop = fopFactory.newFop(MimeConstants.MIME_PDF, foUserAgent, output);

    transformer.transform(
      new SAXSource(reader, inputSource(input, inputUri)),
      new SAXResult(fop.getDefaultHandler())
    );
  }

  private static InputSource inputSource(InputStream in, String systemId) {
    var source = new InputSource(in);
    source.setSystemId(systemId); // FOP and the parser prefix messages with "systemId:line:column:"
    return source;
  }

  static String describe(org.xml.sax.SAXParseException e) {
    return e.getMessage() + " (line " + e.getLineNumber() + ", column " + e.getColumnNumber() + ")";
  }

  private ResourceResolver createResourceResolver() {
    return new ResourceResolver() {
      public Resource getResource(URI uri) throws IOException {
        var byteArray = files.get(uri);
        if (byteArray == null) {
          throw new FileNotFoundException("Resource not registered: " + uri);
        }
        return new Resource(new ByteArrayInputStream(byteArray));
      }

      @Override
      public OutputStream getOutputStream(URI uri) throws IOException {
        throw new IOException("Writing not supported.");
      }
    };
  }
}
