import { JSDOM, type ConstructorOptions } from "jsdom";

import installXPath from "./vendor/jsdom-xpath";

/**
 * A jsdom window whose `document.evaluate` is Wallaby's fixed copy of jsdom's
 * XPath engine, which stays linear on pages with thousands of sibling nodes.
 * Every DOM the extractor evaluates site-config XPath against is made here.
 */
export function createDom(html: string, options: ConstructorOptions = {}): JSDOM {
  const dom = new JSDOM(html, options);
  installXPath(dom.window);
  return dom;
}
