/**
 * jsdom's XPath engine cannot evaluate `name()` in any form, or `local-name()`
 * without an argument, though both are XPath 1.0 that site configs use (for
 * example `//*[local-name()='svg']`). In an HTML document both return the
 * element's lower-case name, which is what `local-name(.)`, a form jsdom does
 * evaluate, returns. Expressions are rewritten to that form before evaluation.
 */
export function normalizeXPath(expression: string): string {
  return expression.replace(/(^|[^\w-])(?:local-name|name)\(\s*\.?\s*\)/g, "$1local-name(.)");
}
