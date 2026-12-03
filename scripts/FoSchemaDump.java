// Dumps the XSL-FO vocabulary FOP knows (elements, properties, enumerated values, compound subproperties, fox:
// extension elements; fox: attributes are among the properties) as JSON, from FOP's own tables. Input for scripts/gen-fo-types.js:
//   java -cp "$(cat target/cp.txt)" scripts/FoSchemaDump.java > target/fo-schema.json
import java.lang.reflect.Field;
import java.util.*;

import org.apache.fop.fo.ElementMapping;
import org.apache.fop.fo.FOElementMapping;
import org.apache.fop.fo.FOPropertyMapping;
import org.apache.fop.fo.extensions.ExtensionElementMapping;
import org.apache.fop.fo.properties.CompoundPropertyMaker;
import org.apache.fop.fo.properties.PropertyMaker;

public class FoSchemaDump {
  static Object field(Class<?> c, Object target, String name) throws Exception {
    Field f = c.getDeclaredField(name);
    f.setAccessible(true);
    return f.get(target);
  }

  static String str(String s) {
    return "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\"";
  }

  static String list(Collection<String> items) {
    StringJoiner j = new StringJoiner(",", "[", "]");
    new TreeSet<>(items).forEach(s -> j.add(str(s)));
    return j.toString();
  }

  static Set<String> keys(PropertyMaker m, String name) throws Exception {
    Map<?, ?> map = (Map<?, ?>) field(PropertyMaker.class, m, name);
    Set<String> out = new TreeSet<>();
    if (map != null) for (Object k : map.keySet()) out.add(String.valueOf(k));
    return out;
  }

  @SuppressWarnings("unchecked")
  public static void main(String[] args) throws Exception {
    PropertyMaker[] generics = FOPropertyMapping.getGenericMappings();
    Map<String, Integer> subPropNames = (Map<String, Integer>) field(FOPropertyMapping.class, null, "subPropNames");
    Map<Integer, String> subNameById = new HashMap<>();
    subPropNames.forEach((n, id) -> subNameById.put(id, n));

    StringJoiner props = new StringJoiner(",\n  ", "{\n  ", "\n}");
    for (int id = 1; id < generics.length; id++) {
      PropertyMaker m = generics[id];
      if (m == null) continue;
      String name = FOPropertyMapping.getPropertyName(id);
      if (name == null) continue;
      Set<String> values = keys(m, "enums");
      values.addAll(keys(m, "keywords"));
      StringJoiner subs = new StringJoiner(",", "{", "}");
      if (m instanceof CompoundPropertyMaker) {
        PropertyMaker[] sub = (PropertyMaker[]) field(CompoundPropertyMaker.class, m, "subproperties");
        for (PropertyMaker s : sub) {
          if (s == null) continue;
          String subName = subNameById.get(s.getPropId() & org.apache.fop.fo.Constants.COMPOUND_MASK);
          if (subName == null) continue;
          Set<String> sv = keys(s, "enums");
          sv.addAll(keys(s, "keywords"));
          subs.add(str(subName) + ":" + list(sv));
        }
      }
      props.add(str(name) + ":{\"values\":" + list(values) + ",\"inherited\":" + m.isInherited() + ",\"sub\":" + subs + "}");
    }

    ElementMapping fo = new FOElementMapping();
    ElementMapping fox = new ExtensionElementMapping();
    System.out.println("{\"elements\":" + list(fo.getTable().keySet().stream().filter(k -> !k.equals("<default>")).toList())
      + ",\n\"foxElements\":" + list(fox.getTable().keySet().stream().filter(k -> !k.equals("<default>")).toList())
      + ",\n\"properties\":" + props + "}");
  }
}
