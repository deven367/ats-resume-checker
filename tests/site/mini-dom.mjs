/** Just enough of an XML DOM to run the DOCX extraction in Node, which has no DOMParser. */

const ENTITIES = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const decode = (text) =>
  text.replace(/&(#x[\da-f]+|#\d+|\w+);/gi, (_, name) => {
    if (name[0] !== "#") return ENTITIES[name];
    return String.fromCodePoint(
      name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1)),
    );
  });

class Element {
  nodeType = 1;
  childNodes = [];
  constructor(name, attributes) {
    this.localName = name.split(":").pop();
    this.attributes = attributes;
  }
  get textContent() {
    return this.childNodes.map((node) => node.textContent).join("");
  }
}

export function parseXml(xml) {
  const root = new Element("#document", []);
  const stack = [root];
  const tokens = /<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
  for (const [, closing, name, attributes, selfClosing, text] of xml.matchAll(tokens)) {
    if (text !== undefined) {
      stack.at(-1).childNodes.push({ nodeType: 3, textContent: decode(text) });
    } else if (closing) {
      stack.pop();
    } else if (name) {
      const parsed = [...attributes.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map(
        ([, key, double, single]) => ({
          localName: key.split(":").pop(),
          value: decode(double ?? single),
        }),
      );
      const element = new Element(name, parsed);
      stack.at(-1).childNodes.push(element);
      if (!selfClosing) stack.push(element);
    }
  }
  return { documentElement: root.childNodes.find((node) => node.nodeType === 1) };
}
