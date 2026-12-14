/**
 * Reading only the start of a large XML part: the import dialog tells what a workbook is from a sheet's
 * first rows and the shared strings they use, and parsing a whole questionnaire's sheet into a DOM on the
 * main thread for that would freeze the page.
 */

/** Start tags of `localName`, with or without a namespace prefix (`<row`, `<x:row`), never a longer name. */
const startTags = (localName: string): RegExp =>
  new RegExp(String.raw`<((?:[A-Za-z_][\w.-]*:)?${localName})(?=[\s/>])`, "g");

/**
 * The text before the start tag of the `index`th (zero-based) `localName` element, with `cut` set; the
 * whole text, `cut` unset, when it holds no more than `index` of them.
 */
export const xmlBeforeElement = (
  xml: string,
  localName: string,
  index: number
): { head: string; cut: boolean } => {
  let seen = 0;
  for (const match of xml.matchAll(startTags(localName))) {
    if (seen === index) return { head: xml.slice(0, match.index), cut: true };
    seen += 1;
  }
  return { head: xml, cut: false };
};

/**
 * `head` with end tags for the elements it left open, named outermost first, each spelled with the prefix
 * its start tag used. A name `head` never opened is skipped.
 */
export const closeXmlElements = (head: string, openLocalNames: readonly string[]): string => {
  const endTags = openLocalNames.flatMap((localName) => {
    const match = startTags(localName).exec(head);
    return match ? [`</${match[1]}>`] : [];
  });
  return head + endTags.reverse().join("");
};
