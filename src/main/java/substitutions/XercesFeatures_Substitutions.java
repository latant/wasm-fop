package substitutions;

import com.oracle.svm.core.annotate.Substitute;
import com.oracle.svm.core.annotate.TargetClass;

/**
 * XML is structure only in wasm-fop: documents are never validated against an XML Schema and XInclude is never
 * processed. The JDK's Xerces still creates its schema validator ({@code XML11Configuration.configurePipeline}) and
 * its XInclude handler ({@code XIncludeAwareParserConfiguration.configurePipeline}) when those features are switched
 * on, which statically pulls in the whole XML Schema implementation (loader, traversers, datatypes, XPath, regex) and
 * XInclude/XPointer. Refusing to create them cuts that graph; switching either feature on fails loudly.
 */
final class XercesFeatures_Substitutions {

  @TargetClass(className = "com.sun.org.apache.xerces.internal.impl.xs.XMLSchemaValidator")
  static final class Target_XMLSchemaValidator {
    @Substitute
    Target_XMLSchemaValidator() {
      throw new UnsupportedOperationException("wasm-fop: XML Schema validation is not supported (XML is structure only)");
    }
  }

  @TargetClass(className = "com.sun.org.apache.xerces.internal.xinclude.XIncludeHandler")
  static final class Target_XIncludeHandler {
    @Substitute
    Target_XIncludeHandler() {
      throw new UnsupportedOperationException("wasm-fop: XInclude is not supported (XML is structure only)");
    }
  }
}
