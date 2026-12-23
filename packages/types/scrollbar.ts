/**
 * The scrollbar of everything Formbricks draws on a page: thin, in the brand colour, on no track. Surveys
 * (`packages/surveys`) and Pop-ups (`packages/creatives`) both write their rules with this, so the two
 * always look the same.
 *
 * `selector` picks the boxes that scroll, `color` is any CSS colour, such as a variable that switches with
 * the appearance.
 */
export const getScrollbarCss = (selector: string, color: string): string =>
  // Safari before 18.2. Browsers that know the standard properties below ignore these.
  `${selector}::-webkit-scrollbar{width:6px;background:transparent}` +
  `${selector}::-webkit-scrollbar-track{background:transparent}` +
  `${selector}::-webkit-scrollbar-thumb{background-color:${color};border:none;border-radius:10px}` +
  `${selector}{scrollbar-width:thin;scrollbar-color:${color} transparent}`;
