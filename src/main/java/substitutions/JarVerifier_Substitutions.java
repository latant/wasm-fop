package substitutions;

import com.oracle.svm.core.annotate.Substitute;
import com.oracle.svm.core.annotate.TargetClass;

/**
 * Jar signature verification is unreachable in practice: the wasm image has no file system and no jar files
 * (resources are embedded). Statically, though, any {@code InputStream} may be a {@code JarInputStream}, and
 * commons-logging's {@code SimpleLog} reads a properties file through a {@code jar:} URL, so the analysis pulls in
 * PKCS#7, X.509, RSA/EC/DSA keys, signatures and every security provider behind them (about 3.5 MB of wasm and
 * 200 MB of run-time memory).
 * Refusing to create a verifier cuts that graph. MessageDigest (MD5 for the PDF file ID), Cipher (PDF encryption)
 * and SecureRandom stay, because FOP reaches them directly. If a jar is ever opened, this fails loudly.
 */
final class JarVerifier_Substitutions {

  @TargetClass(className = "java.util.jar.JarVerifier")
  static final class Target_JarVerifier {
    @Substitute
    Target_JarVerifier(String name, byte[] rawBytes) {
      throw new SecurityException("wasm-fop: jar signature verification is not supported (" + name + ")");
    }
  }
}
