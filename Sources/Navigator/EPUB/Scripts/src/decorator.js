//
//  Copyright 2025 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

import {
  curvedWordOutline,
  curvedWordUnderline,
  getClientRectsNoOverlap,
  rangeBoundingRect,
  rangeClientRects,
  rectContainsPoint,
  toNativeRect,
  unionByLine,
} from "./rect";

/** Rally (RR-9729): a curved underline's thickness: the templates' line, 4 px. */
const curvedUnderlineThickness = 4;
/** Rally (RR-9729): how far each piece of a curved underline overlaps the next. */
const curvedUnderlineOverlap = 1;
import {
  detachVirtualColumns,
  log,
  logErrorMessage,
  rangeFromLocator,
  getOCRCorrectedRect,
  getAllOCRCorrectedRects,
  isHiddenText,
  isInUnreadText,
} from "./utils";
import {
  continuesOnTheSameLine,
  isAtTopOrBottom,
  isDOMIsolated,
  isPageNumber,
  pageNumberIsolation,
} from "./page-number";
import { keepsNewlines } from "./line-breaks";
import {
  hiddenLinesLayout,
  justifiesItsLastLine,
  lineExtent,
} from "./hidden-text";
import {
  joinsAcrossUndrawnWhitespace,
  needsSpaceBetween,
} from "./text-spacing";
import { displayTypeRect, wordRect } from "./display-type";

// Polyfill for iOS 13.3
import { ResizeObserver as ResizeObserverPolyfill } from "@juggle/resize-observer";
const ResizeObserver = window.ResizeObserver || ResizeObserverPolyfill;

let styles = new Map();
let groups = new Map();
var lastGroupId = 0;

/**
 * Returns the document body's writing mode.
 */
function getDocumentWritingMode() {
  return getComputedStyle(document.body).writingMode;
}

/**
 * Returns the closest element ancestor of the given node.
 */
function getContainingElement(node) {
  return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
}

/**
 * Registers a list of additional supported Decoration Templates.
 *
 * Each template object is indexed by the style ID.
 */
export function registerTemplates(newStyles) {
  var stylesheet = "";

  for (const [id, style] of Object.entries(newStyles)) {
    styles.set(id, style);
    if (style.stylesheet) {
      stylesheet += style.stylesheet + "\n";
    }
  }

  if (stylesheet) {
    let styleElement = document.createElement("style");
    styleElement.innerHTML = stylesheet;
    document.getElementsByTagName("head")[0].appendChild(styleElement);
  }

  // Append our containment style for the visible area
  let containStyle = document.createElement("style");
  containStyle.innerHTML = `
    .visible-area {
      contain: layout paint style;
      position: absolute;
      width: 100%;
      height: 100%;
      top: 0px;
      }
  `;
  document.head.appendChild(containStyle);

  // let containerStyle = document.createElement("style");
  // containerStyle.innerHTML = `
  //   .my-general-container {
  //   background-color: rgba(255, 0, 0, 0.3);
  //   }
  // `;
  // document.head.appendChild(containerStyle);

  let imgStyle = document.createElement("style");
  imgStyle.innerHTML = `
    img {
        pointer-events: none;
    }
  `;
  document.head.appendChild(imgStyle);

  log(`Document html content: ${document.innerHTML}`);

  // Process span elements to ensure proper text spacing and handle HTML entities
  processSpansForTextSpacing();
  // log(`Document body text content AFTER: ${document.body.textContent}`);

  // After the text preparation, whose `innerHTML` rewrites replace the
  // elements: the styles go on the ones the page keeps.
  if (window.readium && window.readium.isFixedLayout) {
    layOutHiddenText();
    // A web font that arrives later changes the widths: measure again then.
    if (document.fonts && document.fonts.status === "loading") {
      document.fonts.ready.then(layOutHiddenText);
    }
  }

  // log(
  //   `DID REGISTER TEMPLATES for ${
  //     document.location.href || document.title || "document"
  //   }`
  // );
}

/** The bodies whose text `processSpansForTextSpacing` has prepared. */
const preparedBodies = new WeakSet();

/**
 * Processes spans in the document to ensure proper spacing between text segments.
 * This prevents words from being incorrectly stitched together when extracting text.
 */
function processSpansForTextSpacing() {
  // Once per page (RR-9685): a second pass gave every <br> a second newline,
  // moving each word after it one character further than in the text the app
  // extracts. The body element stays the same through the rewrites below.
  if (preparedBodies.has(document.body)) {
    return;
  }
  preparedBodies.add(document.body);

  // Rally: the virtual columns (utils.js) are the navigator's, not the
  // book's. They are appended once the page has been laid out, which may be
  // before or after this runs, so they sit out the text preparation: the
  // <div>/<p> rewrite below put a newline before them only when they were
  // already there, and the text read aloud ended in "\n\u200B" in some runs
  // and "\n\n\u200B" in others.
  const virtualColumns = detachVirtualColumns();
  try {
    prepareTextForSpacing();
  } finally {
    virtualColumns.forEach((column) => document.body.appendChild(column));
  }
}

function prepareTextForSpacing() {
  // Create a mapping of HTML entities to their character equivalents
  const entityMap = {
    "&rsquo;": "'", // right single quote
    "&lsquo;": "'", // left single quote
    "&rdquo;": '"', // right double quote
    "&ldquo;": '"', // left double quote
    "&ndash;": "–", // en dash
    "&mdash;": "—", // em dash
    "&nbsp;": " ", // non-breaking space
    // Not &amp;, &lt; nor &gt;: innerHTML escapes the &, < and > of the text
    // with them, and the text already holds the characters. Writing them back
    // unescaped breaks the markup, and XHTML pages throw (SyntaxError), which
    // stopped the whole text preparation below.
  };

  // Handle HTML entities - decode them properly
  const entityPattern = new RegExp(Object.keys(entityMap).join("|"), "gi");
  document.body.innerHTML = document.body.innerHTML.replace(
    entityPattern,
    (match) => entityMap[match.toLowerCase()]
  );

  // Create a mapping of Unicode ligatures to their regular character equivalents
  // Keep it the same as `ligatures` in the Swift text extractor
  // (ResourceContentExtractor.swift, RR-9684).
  const ligatureMap = {
    "\uFB00": "ff", // ﬀ -> ff
    "\uFB01": "fi", // ﬁ -> fi
    "\uFB02": "fl", // ﬂ -> fl
    "\uFB03": "ffi", // ﬃ -> ffi
    "\uFB04": "ffl", // ﬄ -> ffl
    "\uFB05": "st", // ﬅ -> st
    "\uFB06": "st", // ﬆ -> st
    "\u0132": "IJ", // Ĳ -> IJ
    "\u0133": "ij", // ĳ -> ij
    "\u0152": "OE", // Œ -> OE
    "\u0153": "oe", // œ -> oe
  };

  // Replace all ligatures in one pass using a function
  const ligaturePattern = new RegExp(Object.keys(ligatureMap).join("|"), "g");
  document.body.innerHTML = document.body.innerHTML.replace(
    ligaturePattern,
    (match) => ligatureMap[match]
  );

  // Continue with the rest of the function
  // Before the <div>/<p> rewrite: it adds no second newline after the one a
  // <br> got, and its re-parse merges that newline into the next line's text
  // node, as the innerHTML rewrite this pass replaces left them.
  separateLineBreaks();
  document.body.innerHTML = document.body.innerHTML.replace(
    /([^\n])<(div|p)/g,
    "$1\n<$2"
  );

  const joined = joinGlyphsAcrossUndrawnWhitespace();
  insertSpacesBetweenTextFragments(joined);
}

/**
 * Rally: lays the hidden text of a fixed layout out where the page prints the
 * text it stands for (hidden-text.js): lines the book breaks with <br>
 * (RR-9323), and lines set to fill their box (RR-5221).
 */
function layOutHiddenText() {
  layHiddenTextOnItsLines();
  justifyHiddenLinesOverTheirBoxes();
}

/**
 * The inline styles `layHiddenTextOnItsLines` changed, by element, as the book
 * had them, so a second pass starts from the book's layout.
 */
const hiddenTextInlineStyles = new Map();

/**
 * Rally (RR-9323): lays hidden text whose lines the book breaks with <br> out
 * on those lines, as the text printed in the picture under it is
 * (hidden-text.js): keeps it from wrapping, and narrows a line a little wider
 * than its box to fit. Fixed layouts only. Text that shows is left alone: it
 * is drawn where it is laid out.
 *
 * A line is narrowed with a smaller font, its line height kept in px, so every
 * line stays where it was and keeps its own alignment. A transform would not:
 * WebKit starts a line too wide for its box at the box's start whatever the
 * alignment, so a centred block squeezed toward its centre moved such a line
 * a word to the right ("Good Night, Escargot" p.2, the dedication).
 *
 * Every style is read before the first change, and every width after it, so
 * the page is laid out twice, once more where a line is narrowed.
 */
function layHiddenTextOnItsLines() {
  try {
    restoreHiddenTextStyles();

    const blocks = [];
    for (const lineBreak of document.body.getElementsByTagName("br")) {
      const block = blockAround(lineBreak);
      if (block && !blocks.includes(block)) {
        blocks.push(block);
      }
    }
    const hidden = blocks.filter(isHiddenText);
    if (hidden.length === 0) {
      return;
    }

    hidden.forEach((block) => {
      hiddenTextInlineStyles.set(block, {
        whiteSpace: inlineStyle(block, "white-space"),
        fontSize: inlineStyle(block, "font-size"),
        lineHeight: inlineStyle(block, "line-height"),
      });
      block.style.setProperty("white-space", "nowrap", "important");
    });

    const measures = hidden.map((block) => {
      const style = getComputedStyle(block);
      const range = document.createRange();
      range.selectNodeContents(block);
      const bounds = rangeBoundingRect(range);
      const extent = textExtent(block, style, bounds);
      const layout = hiddenLinesLayout(extent);
      // "normal" has no px value: the lines' own height, now one per <br>.
      const lines = block.getElementsByTagName("br").length + 1;
      const lineHeight =
        style.lineHeight === "normal"
          ? bounds.height / lines
          : parseFloat(style.lineHeight);
      log(
        `HIDDEN TEXT :: ${JSON.stringify(extent)}: ${JSON.stringify(layout)}`
      );
      return { layout, fontSize: parseFloat(style.fontSize), lineHeight };
    });

    hidden.forEach((block, index) => {
      const { layout, fontSize, lineHeight } = measures[index];
      if (!layout.nowrap) {
        restoreInlineStyle(
          block,
          "white-space",
          hiddenTextInlineStyles.get(block).whiteSpace
        );
        hiddenTextInlineStyles.delete(block);
      } else if (layout.scale < 1 && fontSize > 0 && lineHeight > 0) {
        block.style.setProperty("line-height", `${lineHeight}px`, "important");
        block.style.setProperty(
          "font-size",
          `${fontSize * layout.scale}px`,
          "important"
        );
      }
    });
  } catch (error) {
    logErrorMessage(`Hidden text lines: ${error.message}`);
  }
}

/**
 * How wide `block`'s text (`bounds`, page px) is against its content box, as
 * `lineExtent` (hidden-text.js) takes them. `style` is the block's computed
 * style.
 */
function textExtent(block, style, bounds) {
  // The box's own fractional edges, as the text's rects are measured:
  // `clientWidth` rounds down, and a box as wide as its text (positioned,
  // no width) came out a fraction of a px too narrow for it.
  const box = block.getBoundingClientRect();
  return lineExtent({
    textLeft: bounds.left,
    textRight: bounds.right,
    boxLeft:
      box.left +
      (parseFloat(style.paddingLeft) || 0) +
      (parseFloat(style.borderLeftWidth) || 0),
    boxRight:
      box.right -
      (parseFloat(style.paddingRight) || 0) -
      (parseFloat(style.borderRightWidth) || 0),
    direction: style.direction,
  });
}

/**
 * The inline `text-align-last` of the blocks `justifyHiddenLinesOverTheirBoxes`
 * justified, as the book had it.
 */
const justifiedLineInlineStyles = new Map();

/**
 * Rally (RR-5221): justifies the line of a hidden, justified block of one line
 * that the book positions on the page itself, when it comes out narrower than
 * its box (hidden-text.js, `justifiesItsLastLine`): its words spread over the
 * box, as the printed line's do. Fixed layouts only; text that shows is left
 * alone, as it is drawn where it is laid out.
 *
 * Every block is measured before the first one changes.
 */
function justifyHiddenLinesOverTheirBoxes() {
  try {
    justifiedLineInlineStyles.forEach((original, block) => {
      restoreInlineStyle(block, "text-align-last", original);
    });
    justifiedLineInlineStyles.clear();

    // The styles first: an element's text is built from all of its
    // descendants', and only a few elements are positioned justified blocks.
    const blocks = Array.from(document.body.querySelectorAll("*")).filter(
      (element) => {
        const style = getComputedStyle(element);
        return (
          (style.position === "absolute" || style.position === "fixed") &&
          style.textAlign === "justify" &&
          style.textAlignLast === "auto" &&
          element.textContent.trim().length > 0 &&
          isHiddenText(element)
        );
      }
    );
    const justified = blocks.filter((block) => {
      const range = document.createRange();
      range.selectNodeContents(block);
      const rects = rangeClientRects(range).filter((rect) => rect.width > 0);
      const style = getComputedStyle(block);
      const extent = textExtent(block, style, rangeBoundingRect(range));
      // "normal" is 0.
      const wordSpacing = parseFloat(style.wordSpacing) || 0;
      const justifies = justifiesItsLastLine({
        lines: unionByLine(rects).length,
        wordSpacing,
        ...extent,
      });
      log(
        `HIDDEN LINE :: ${JSON.stringify({
          ...extent,
          wordSpacing,
        })}: justify ${justifies}`
      );
      return justifies;
    });
    justified.forEach((block) => {
      justifiedLineInlineStyles.set(
        block,
        inlineStyle(block, "text-align-last")
      );
      block.style.setProperty("text-align-last", "justify", "important");
    });
  } catch (error) {
    logErrorMessage(`Hidden justified lines: ${error.message}`);
  }
}

function restoreHiddenTextStyles() {
  hiddenTextInlineStyles.forEach((original, block) => {
    restoreInlineStyle(block, "white-space", original.whiteSpace);
    restoreInlineStyle(block, "font-size", original.fontSize);
    restoreInlineStyle(block, "line-height", original.lineHeight);
  });
  hiddenTextInlineStyles.clear();
}

function inlineStyle(element, property) {
  return {
    value: element.style.getPropertyValue(property),
    priority: element.style.getPropertyPriority(property),
  };
}

function restoreInlineStyle(element, property, { value, priority }) {
  element.style.setProperty(property, value, priority);
}

/** The nearest element around `node` that lays out lines (not an inline one). */
function blockAround(node) {
  let element = node.parentElement;
  while (element && element !== document.body) {
    const display = getComputedStyle(element).display;
    if (display !== "inline" && display !== "contents") {
      return element;
    }
    element = element.parentElement;
  }
  return null;
}

/**
 * Gives every <br> exactly one "\n" in `textContent`, so the words on either
 * side of it stay apart, without changing what the page draws. The decision
 * lives in line-breaks.js, which is covered by tests.
 *
 * It walks the DOM instead of rewriting `innerHTML`, so it also covers the
 * <br> with attributes, which serialize as `<br class="…" />`, and HTML
 * pages' `<br>`. Every style is read before the first change, so the page is
 * laid out once.
 */
function separateLineBreaks() {
  const lineBreaks = Array.from(document.body.getElementsByTagName("br"));
  const replaced = lineBreaks.map((lineBreak) =>
    keepsNewlines(getComputedStyle(lineBreak))
  );
  lineBreaks.forEach((lineBreak, index) => {
    const newline = document.createTextNode("\n");
    if (replaced[index]) {
      lineBreak.replaceWith(newline);
    } else {
      lineBreak.after(newline);
    }
  });
}

const SVG_NAMESPACE = "http://www.w3.org/2000/svg";

// The SVG elements that draw the text they contain. SVG draws no other text,
// whitespace included.
const SVG_TEXT_ELEMENTS = ["text", "tspan", "textPath"];

/**
 * Removes the whitespace that splits a word drawn one glyph at a time, e.g.
 * the newline between the SVG <text> elements of a curved title, or between
 * the <p> elements of a bouncing word (RR-6140). The page draws none of it,
 * but `textContent` keeps it, so "Rumble" read as "R u m b l e". The decision
 * lives in text-spacing.js, which is covered by tests.
 *
 * The whitespace between two glyphs can be more than one text node, e.g. a
 * newline inside the <g> that holds one glyph and another after it (RR-9729,
 * 9781465411020 p.8): the whole run goes, but only when the page draws none of
 * it.
 *
 * Never touches the newline of a <br>, nor whitespace that is drawn or kept as
 * a line break, nor OCR overlays, where each element holds a whole word.
 * Everything is measured before the first removal, so the page is laid out
 * once; whitespace that is not drawn does not move anything when it goes.
 *
 * Returns the text nodes that now follow the glyph they were joined to, which
 * `insertSpacesBetweenTextFragments` must leave joined: it would split glyphs
 * tilted different ways (a bouncing word's "n" and "c").
 */
function joinGlyphsAcrossUndrawnWhitespace() {
  const nodes = textNodes().filter((node) => node.nodeValue.length > 0);
  const transforms = new Map();
  const removable = [];
  const joined = new Set();
  for (let index = 0; index < nodes.length; ) {
    const previous = nodes[index];
    let end = index + 1;
    while (end < nodes.length && isWhitespace(nodes[end])) {
      end++;
    }
    const whitespace = nodes.slice(index + 1, end);
    const next = nodes[end];
    index = end;
    if (
      isWhitespace(previous) ||
      !next ||
      whitespace.length === 0 ||
      !whitespace.every(isUndrawnWhitespace) ||
      isOCRWord(previous) ||
      isOCRWord(next)
    ) {
      continue;
    }
    if (
      joinsAcrossUndrawnWhitespace(
        {
          text: previous.nodeValue,
          rect: characterRect(previous, previous.nodeValue.length - 1),
          ...drawnTransform(previous.parentElement, transforms),
        },
        {
          text: next.nodeValue,
          rect: characterRect(next, 0),
          ...drawnTransform(next.parentElement, transforms),
        }
      )
    ) {
      removable.push(...whitespace);
      joined.add(next);
    }
  }
  removable.forEach((node) => node.remove());
  return joined;
}

function textNodes() {
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) =>
        node.parentElement && node.parentElement.closest("script, style")
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    }
  );
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes.push(node);
  }
  return nodes;
}

function isWhitespace(node) {
  return !/\S/.test(node.nodeValue);
}

/**
 * Whether the text `node` is only whitespace, which the page does not draw and
 * which is not the newline of a <br>.
 */
function isUndrawnWhitespace(node) {
  const parent = node.parentElement;
  if (!parent || !isWhitespace(node)) {
    return false;
  }
  if (isLineBreak(node.previousSibling) || isLineBreak(node.nextSibling)) {
    return false;
  }
  // A space drawn as an SVG text element of its own separates two words, even
  // where WebKit gives it no width (9781338747836's curved title).
  if (isSVGSpaceGlyph(parent)) {
    return false;
  }
  if (isOutsideSVGText(parent)) {
    return true;
  }
  if (keepsNewlines(getComputedStyle(parent))) {
    return false;
  }
  const range = document.createRange();
  range.selectNodeContents(node);
  for (const rect of range.getClientRects()) {
    if (rect.width > 0) {
      return false;
    }
  }
  return true;
}

function isLineBreak(node) {
  return !!node && node.nodeName.toLowerCase() === "br";
}

/**
 * Whether `element` is an SVG element whose own text SVG never draws.
 */
function isSVGSpaceGlyph(element) {
  return (
    element.namespaceURI === SVG_NAMESPACE &&
    SVG_TEXT_ELEMENTS.includes(element.localName) &&
    !/\S/.test(element.textContent)
  );
}

function isOutsideSVGText(element) {
  return (
    element.namespaceURI === SVG_NAMESPACE &&
    !SVG_TEXT_ELEMENTS.includes(element.localName)
  );
}

/**
 * Whether the text `node` is in an OCR overlay, where every element holds one
 * whole word (Rally's OCR tool lays out `.text-overlay` elements in an
 * `.ocr-container`).
 */
function isOCRWord(node) {
  return !!node.parentElement && !!node.parentElement.closest(".text-overlay");
}

/**
 * Inserts a space wherever two pieces of text touch in the DOM but are drawn
 * apart on the page, e.g. the line fragments of a PDF-converted fixed layout.
 * The decision lives in text-spacing.js, which is covered by tests.
 *
 * Everything is measured before the first insertion, so the page is laid out
 * once instead of once per inserted space. The text nodes in `joined` stay
 * attached to the glyph before them (`joinGlyphsAcrossUndrawnWhitespace`).
 */
function insertSpacesBetweenTextFragments(joined = new Set()) {
  const walker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) =>
        node.parentElement && node.parentElement.closest("script, style")
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
    }
  );

  const transforms = new Map();
  const spacesBefore = [];
  let previous = null;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.nodeValue.length === 0) {
      continue;
    }
    if (
      previous &&
      !joined.has(node) &&
      needsSpaceBetween(
        {
          text: previous.nodeValue,
          rect: characterRect(previous, previous.nodeValue.length - 1),
          ...drawnTransform(previous.parentElement, transforms),
        },
        {
          text: node.nodeValue,
          rect: characterRect(node, 0),
          ...drawnTransform(node.parentElement, transforms),
        }
      )
    ) {
      spacesBefore.push({ node, previous });
    }
    previous = node;
  }

  for (const { node, previous } of spacesBefore) {
    const point = spaceInsertionPoint(node, previous);
    // A zero-size space: it separates the words in `textContent` without
    // moving the text that follows it inline.
    const space = document.createElement("span");
    space.style.fontSize = "0";
    space.textContent = " ";
    point.parentNode.insertBefore(space, point);
  }
}

/**
 * Returns the box of the character at `index` in the text `node`, or null when
 * it is not rendered.
 */
function characterRect(node, index) {
  const range = document.createRange();
  range.setStart(node, index);
  range.setEnd(node, index + 1);
  for (const rect of range.getClientRects()) {
    if (rect.width > 0 || rect.height > 0) {
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        right: rect.right,
      };
    }
  }
  return null;
}

/**
 * Returns how the text of `element` is drawn: { angle, fontSize }, the angle in
 * radians and the font size once the CSS transforms of its ancestors are
 * applied. `cache` maps elements to the transform they apply to their
 * children ({ angle, scale }).
 */
function drawnTransform(element, cache) {
  if (!element) {
    return { angle: 0, fontSize: 0 };
  }
  const { angle, scale } = transformOf(element, cache);
  return {
    angle,
    fontSize: parseFloat(getComputedStyle(element).fontSize) * scale,
  };
}

function transformOf(element, cache) {
  if (!element) {
    return { angle: 0, scale: 1 };
  }
  if (cache.has(element)) {
    return cache.get(element);
  }
  let { angle, scale } = transformOf(element.parentElement, cache);
  const matrix = /^matrix\(([^,]+),([^,]+),/.exec(
    getComputedStyle(element).transform
  );
  if (matrix) {
    const a = parseFloat(matrix[1]);
    const b = parseFloat(matrix[2]);
    angle += Math.atan2(b, a);
    scale *= Math.hypot(a, b);
  }
  const transform = { angle, scale };
  cache.set(element, transform);
  return transform;
}

/**
 * Returns the node to insert a space before so that it lands between
 * `previous` and `node`: the outermost element that starts with `node` and
 * does not contain `previous`, keeping the space out of the next word's
 * element.
 */
function spaceInsertionPoint(node, previous) {
  let point = node;
  while (
    !point.previousSibling &&
    point.parentNode &&
    point.parentNode !== document.body &&
    !point.parentNode.contains(previous)
  ) {
    point = point.parentNode;
  }
  return point;
}

/**
 * Returns an instance of DecorationGroup for the given group name.
 */
export function getDecorations(groupName) {
  var group = groups.get(groupName);
  if (!group) {
    let id = "r2-decoration-" + lastGroupId++;
    group = DecorationGroup(id, groupName);
    groups.set(groupName, group);
  }
  return group;
}

/**
 * Handles click events on a Decoration.
 * Returns whether a decoration matched this event.
 */
export function handleDecorationClickEvent(event, clickEvent) {
  let target = findDecorationTarget(event);
  if (!target) {
    return false;
  }
  webkit.messageHandlers.decorationActivated.postMessage({
    id: target.item.decoration.id,
    group: target.group,
    rect: toNativeRect(wordRect(target.item.range)),
    click: clickEvent,
  });
  return true;
}

/**
 * Finds any Decoration under the given pointer event, if any.
 */
export function findDecorationTarget(event) {
  if (groups.size === 0) {
    return null;
  }

  for (const [group, groupContent] of groups) {
    if (!groupContent.isActivable()) {
      continue;
    }

    for (const item of groupContent.items.reverse()) {
      if (!item.clickableElements) {
        continue;
      }
      for (const element of item.clickableElements) {
        let rect = element.getBoundingClientRect().toJSON();
        if (rectContainsPoint(rect, event.clientX, event.clientY, 1)) {
          return { group, item, element, rect };
        }
      }
    }
  }
  return null;
}

/**
 * Creates a DecorationGroup object from a unique HTML ID and its name.
 */
export function DecorationGroup(groupId, groupName) {
  var items = [];
  var lastItemId = 0;
  var container = null;
  var activable = false;
  var visibleContainers = [];

  function isActivable() {
    return activable;
  }

  function setActivable() {
    activable = true;
  }

  /**
   * Adds a new decoration to the group.
   */
  function add(decoration) {
    let id = groupId + "-" + lastItemId++;

    let range = rangeFromLocator(decoration.locator);
    if (!range) {
      log("Can't locate DOM range for decoration", decoration);
      return;
    }

    let item = { id, decoration, range, enhanced: false };
    items.push(item);
    layout(item, true);
  }

  function addEnhanced(decoration) {
    let id = groupId + "-" + lastItemId++;

    let range = rangeFromLocator(decoration.locator);
    if (!range) {
      log("Can't locate DOM range for decoration", decoration);
      return;
    }

    let item = { id, decoration, range, enhanced: true };
    items.push(item);
    layoutEnhanced(item, true);
  }

  /**
   * Removes the decoration with given ID from the group.
   */
  function remove(decorationId) {
    let index = items.findIndex((i) => i.decoration.id === decorationId);
    if (index === -1) {
      return;
    }

    let item = items[index];
    items.splice(index, 1);
    item.clickableElements = null;
    if (item.container) {
      item.container.remove();
      item.container = null;
    }
  }

  /**
   * Notifies that the given decoration was modified and needs to be updated.
   */
  function update(decoration) {
    remove(decoration.id);
    add(decoration);
  }

  /**
   * Removes all decorations from this group.
   */
  function clear() {
    clearContainer();
    items.length = 0;
  }

  function clearAllEnhanced() {
    log(`clearAllEnhanced`);
    visibleContainers.forEach((container) => {
      log(`clearing container: ${container.id}`);
      container.remove();
      container = null;
    });

    visibleContainers.length = 0;
  }

  function clearEnhanced(decorationId) {
    // Iterate over each item in the items array
    log(`trying to clear decorsation: ${decorationId}`);
    items.forEach((item) => {
      // Check if the item's decoration id matches the one we want to remove
      if (item.decoration.id === decorationId && item.container) {
        item.container.remove();
      }
    });

    // Optionally, remove the item from the items array if you want to stop tracking it
    items = items.filter((item) => item.decoration.id !== decorationId);
  }

  /**
   * Recreates the decoration elements.
   *
   * To be called after reflowing the resource, for example.
   */
  function requestLayout() {
    clearContainer();
    clearAllEnhanced();
    cachedTextContentBounds = null;
    items.forEach((item) => {
      // A failure on a single item must not abort the whole relayout,
      // otherwise every decoration cleared above stays gone.
      try {
        if (item.enhanced) {
          layoutEnhanced(item, false, true);
        } else {
          layout(item, false);
        }
      } catch (error) {
        logErrorMessage(
          `Error laying out decoration ${item.id}: ${error.message}`
        );
      }
    });
  }

  /**
   * Layouts a single Decoration item.
   */
  function layout(item, postMessage) {
    let groupContainer = requireContainer();

    let style = styles.get(item.decoration.style);
    if (!style) {
      logErrorMessage(`Unknown decoration style: ${item.decoration.style}`);
      return;
    }

    // Rally (RR-9948, RR-2905, RR-4607): unread text is not marked here
    // either. The app lays a word out here, not in `layoutEnhanced`, when the
    // text before it ends in a dash ("Part One—The Beginning"), and the read
    // and skipped words of a reflowable resource always.
    if (isInUnreadText(item.range.startContainer)) {
      log(
        `UNREAD TEXT :: not marked: ${item.decoration.locator.text.highlight}`
      );
      if (postMessage) {
        webkit.messageHandlers.decorationRect.postMessage({
          id: item.decoration.id,
          group: groupName,
          rect: { left: 0, top: 0, width: 0, height: 0 },
          ocrLayout: false,
        });
      }
      return;
    }

    let itemContainer = document.createElement("div");
    itemContainer.id = item.id;
    itemContainer.dataset.style = item.decoration.style;
    itemContainer.style.pointerEvents = "none";

    const documentWritingMode = getDocumentWritingMode();
    const isVertical =
      documentWritingMode === "vertical-rl" ||
      documentWritingMode === "vertical-lr";

    const scrollingElement = document.scrollingElement;
    const { scrollLeft: xOffset, scrollTop: yOffset } = scrollingElement;
    const viewportWidth = isVertical ? window.innerHeight : window.innerWidth;
    const viewportHeight = isVertical ? window.innerWidth : window.innerHeight;

    const columnCount =
      parseInt(
        getComputedStyle(document.documentElement).getPropertyValue(
          "column-count"
        )
      ) || 1;
    const pageSize =
      (isVertical ? viewportHeight : viewportWidth) / columnCount;

    function positionElement(element, rect, boundingRect, writingMode) {
      element.style.position = "absolute";
      const isVerticalRL = writingMode === "vertical-rl";
      const isVerticalLR = writingMode === "vertical-lr";

      if (isVerticalRL || isVerticalLR) {
        if (style.width === "wrap") {
          element.style.width = `${rect.width}px`;
          element.style.height = `${rect.height}px`;
          if (isVerticalRL) {
            element.style.right = `${
              -rect.right - xOffset + scrollingElement.clientWidth
            }px`;
          } else {
            // vertical-lr
            element.style.left = `${rect.left + xOffset}px`;
          }
          element.style.top = `${rect.top + yOffset}px`;
        } else if (style.width === "viewport") {
          element.style.width = `${rect.height}px`;
          element.style.height = `${viewportWidth}px`;
          const top = Math.floor(rect.top / viewportWidth) * viewportWidth;
          if (isVerticalRL) {
            element.style.right = `${-rect.right - xOffset}px`;
          } else {
            // vertical-lr
            element.style.left = `${rect.left + xOffset}px`;
          }
          element.style.top = `${top + yOffset}px`;
        } else if (style.width === "bounds") {
          element.style.width = `${boundingRect.height}px`;
          element.style.height = `${viewportWidth}px`;
          if (isVerticalRL) {
            element.style.right = `${
              -boundingRect.right - xOffset + scrollingElement.clientWidth
            }px`;
          } else {
            // vertical-lr
            element.style.left = `${boundingRect.left + xOffset}px`;
          }
          element.style.top = `${boundingRect.top + yOffset}px`;
        } else if (style.width === "page") {
          element.style.width = `${rect.height}px`;
          element.style.height = `${pageSize}px`;
          const top = Math.floor(rect.top / pageSize) * pageSize;
          if (isVerticalRL) {
            element.style.right = `${
              -rect.right - xOffset + scrollingElement.clientWidth
            }px`;
          } else {
            // vertical-lr
            element.style.left = `${rect.left + xOffset}px`;
          }
          element.style.top = `${top + yOffset}px`;
        }
      } else {
        if (style.width === "wrap") {
          element.style.width = `${rect.width}px`;
          element.style.height = `${rect.height}px`;
          element.style.left = `${rect.left + xOffset}px`;
          element.style.top = `${rect.top + yOffset}px`;
        } else if (style.width === "viewport") {
          element.style.width = `${viewportWidth}px`;
          element.style.height = `${rect.height}px`;
          const left = Math.floor(rect.left / viewportWidth) * viewportWidth;
          element.style.left = `${left + xOffset}px`;
          element.style.top = `${rect.top + yOffset}px`;
        } else if (style.width === "bounds") {
          element.style.width = `${boundingRect.width}px`;
          element.style.height = `${rect.height}px`;
          element.style.left = `${boundingRect.left + xOffset}px`;
          element.style.top = `${rect.top + yOffset}px`;
        } else if (style.width === "page") {
          element.style.width = `${pageSize}px`;
          element.style.height = `${rect.height}px`;
          const left = Math.floor(rect.left / pageSize) * pageSize;
          element.style.left = `${left + xOffset}px`;
          element.style.top = `${rect.top + yOffset}px`;
        }
      }
    }

    // Rally (RR-9369): a word in display type is decorated on its ink.
    const displayRect = displayTypeRect(item.range);
    let boundingRect = displayRect || rangeBoundingRect(item.range);

    let elementTemplate;
    try {
      let template = document.createElement("template");
      template.innerHTML = item.decoration.element.trim();
      elementTemplate = template.content.firstElementChild;
    } catch (error) {
      logErrorMessage(
        `Invalid decoration element "${item.decoration.element}": ${error.message}`
      );
      return;
    }

    if (style.layout === "boxes") {
      const doNotMergeHorizontallyAlignedRects =
        !documentWritingMode.startsWith("vertical");
      const startElement = getContainingElement(item.range.startContainer);
      // Decorated text may have a different writingMode from document body
      const decoratorWritingMode = getComputedStyle(startElement).writingMode;

      const clientRects = (
        displayRect
          ? [displayRect]
          : getClientRectsNoOverlap(
              item.range,
              doNotMergeHorizontallyAlignedRects
            )
      ).sort((r1, r2) => {
        if (r1.top !== r2.top) return r1.top - r2.top;
        if (decoratorWritingMode === "vertical-rl") {
          return r2.left - r1.left;
        } else if (decoratorWritingMode === "vertical-lr") {
          return r1.left - r2.left;
        } else {
          return r1.left - r2.left;
        }
      });

      for (let clientRect of clientRects) {
        const line = elementTemplate.cloneNode(true);
        line.style.pointerEvents = "none";
        line.dataset.writingMode = decoratorWritingMode;
        positionElement(line, clientRect, boundingRect, documentWritingMode);
        itemContainer.append(line);
      }
    } else if (style.layout === "bounds") {
      const bounds = elementTemplate.cloneNode(true);
      bounds.style.pointerEvents = "none";
      bounds.dataset.writingMode = documentWritingMode;
      positionElement(bounds, boundingRect, boundingRect, documentWritingMode);

      itemContainer.append(bounds);
    }

    groupContainer.append(itemContainer);
    item.container = itemContainer;
    item.clickableElements = Array.from(
      itemContainer.querySelectorAll("[data-activable='1']")
    );
    if (item.clickableElements.length === 0) {
      item.clickableElements = Array.from(itemContainer.children);
    }

    if (postMessage) {
      webkit.messageHandlers.decorationRect.postMessage({
        id: item.decoration.id,
        group: groupName,
        rect: toNativeRect(boundingRect),
        ocrLayout: false,
      });
    }
  }

  let cachedTextContentBounds = null;

  // Computes the vertical extent (minY/maxY) of all text content on the
  // page so we can check whether an element is at the top/bottom of the
  // actual text area rather than the viewport.
  function getTextContentBounds() {
    if (cachedTextContentBounds) return cachedTextContentBounds;

    let minY = Infinity;
    let maxY = -Infinity;

    // OCR layouts: every word is in its own .text-overlay element
    let textElements = document.querySelectorAll(".text-overlay");

    if (textElements.length === 0) {
      // Regular fixed-layout: text frames inside the text layer
      textElements = document.querySelectorAll(
        '#text-layer [class*="textframe"], #main-content [class*="textframe"]'
      );
    }

    for (const el of textElements) {
      const rect = el.getBoundingClientRect();
      if (rect.height > 0 && rect.width > 0) {
        minY = Math.min(minY, rect.top);
        maxY = Math.max(maxY, rect.bottom);
      }
    }

    if (minY === Infinity || maxY === -Infinity) {
      cachedTextContentBounds = {
        minY: 0,
        maxY: window.innerHeight,
        measured: false,
      };
    } else {
      cachedTextContentBounds = { minY, maxY, measured: true };
    }

    return cachedTextContentBounds;
  }

  // Rect of the first non-space character after `range`, or null.
  function rectOfNextCharacter(range) {
    let node = range.endContainer;
    if (node.nodeType !== Node.TEXT_NODE) {
      return null;
    }
    const walker = document.createTreeWalker(
      document.body,
      NodeFilter.SHOW_TEXT
    );
    walker.currentNode = node;
    let offset = range.endOffset;
    while (node) {
      const index = node.data.slice(offset).search(/\S/);
      if (index !== -1) {
        const characterRange = document.createRange();
        characterRange.setStart(node, offset + index);
        characterRange.setEnd(node, offset + index + 1);
        return characterRange.getBoundingClientRect();
      }
      node = walker.nextNode();
      offset = 0;
    }
    return null;
  }

  function layoutEnhanced(item, postMessage, isRelayout = false) {
    let style = styles.get(item.decoration.style);
    if (!style) {
      logErrorMessage(`Unknown decoration style: ${item.decoration.style}`);
      return;
    }

    // Get the bounding rect for the decoration
    let boundingRect = rangeBoundingRect(item.range);

    // Calculate which page (container) this decoration belongs to based on its left position
    let viewportWidth = window.innerWidth;
    let pageIndex = 0;

    function postMessageWithInvalidRect() {
      logErrorMessage(`fallback to invalid rect`);
      if (postMessage) {
        webkit.messageHandlers.decorationRect.postMessage({
          id: item.decoration.id,
          group: groupName,
          rect: { left: 0, top: 0, width: 0, height: 0 },
          ocrLayout: false,
        });
      }
    }

    try {
      log(
        `bounding rect: {left: ${boundingRect.left}, top: ${boundingRect.top}, width: ${boundingRect.width}, height: ${boundingRect.height} for: ${item.range}}`
      );
      // Skip the visibility filter when relaying out existing decorations:
      // after the spread is scrolled to the reading position, decorations on
      // previous pages legitimately have negative client rects. They were
      // already validated when first added, so they must be redrawn.
      const documentLeft = boundingRect.left + window.scrollX;
      const documentTop =
        boundingRect.top + document.scrollingElement.scrollTop;
      if (
        !isRelayout &&
        item.decoration.userInfo.shoulNotBeIgnored !== true &&
        (documentLeft + boundingRect.width < 0 ||
          documentTop + boundingRect.height < 0)
      ) {
        postMessageWithInvalidRect();
        return;
      }

      pageIndex = Math.max(
        0,
        Math.floor((boundingRect.left + window.scrollX) / viewportWidth)
      );
    } catch (error) {
      logErrorMessage(`Error calculating page index: ${error.message}`);
      postMessageWithInvalidRect();
      return;
    }

    // Rally (RR-9948): text clipped away for screen readers only has no
    // place on the page: read-aloud skips it, as it skips a page number.
    // Rally (RR-2905, RR-4607): so do letters drawn as ornaments, and text
    // drawing nothing in a reflowable resource.
    if (isInUnreadText(item.range.startContainer)) {
      log(
        `UNREAD TEXT :: not marked: ${item.decoration.locator.text.highlight}`
      );
      postMessageWithInvalidRect();
      return;
    }

    // Skip page numbers: they must not be highlighted nor read aloud. The
    // decision itself lives in page-number.js, which is covered by tests.
    const startTime = performance.now();

    const text = item.decoration.locator.text.highlight;
    if (text && isPageNumber(text)) {
      log(`PAGE NUMBER :: page number detected: ${text}`);

      // Check position relative to the actual text content area, not the
      // viewport — handles pages where text is in a smaller centered section.
      if (isAtTopOrBottom(boundingRect.top, getTextContentBounds())) {
        log(`PAGE NUMBER :: is at top or bottom: ${text}`);

        const before = item.decoration.locator.text.before || "";
        const after = item.decoration.locator.text.after || "";

        let domIsolated = false;
        try {
          let startNode = item.range.startContainer;
          if (startNode.nodeType === Node.TEXT_NODE) {
            startNode = startNode.parentElement;
          }
          domIsolated = isDOMIsolated({
            text,
            parentText: startNode.textContent,
            isInOCRLayout:
              !!startNode.closest(".ocr-container") ||
              startNode.classList.contains("text-overlay"),
          });
        } catch (error) {
          log(`PAGE NUMBER :: DOM isolation check failed: ${error.message}`);
        }

        let followedOnSameLine = false;
        try {
          followedOnSameLine = continuesOnTheSameLine(
            boundingRect,
            rectOfNextCharacter(item.range)
          );
        } catch (error) {
          log(`PAGE NUMBER :: next character check failed: ${error.message}`);
        }

        const { isolated, checks } = pageNumberIsolation({
          before,
          after,
          domIsolated,
          followedOnSameLine,
        });

        log(
          `PAGE NUMBER :: isolation check took ${(
            performance.now() - startTime
          ).toFixed(3)} ms for: ${text}`
        );
        log(`PAGE NUMBER :: before: "${before}"`);
        log(`PAGE NUMBER :: after: "${after}"`);
        log(`PAGE NUMBER :: checks: ${JSON.stringify(checks)}`);

        if (isolated) {
          log(`PAGE NUMBER :: is isolated: ${text}`);
          postMessageWithInvalidRect();
          return;
        }
      }
    }

    let visibleAreaResponse = applyContainmentToArea(pageIndex); // Get or create the container for this page
    let visibleArea = visibleAreaResponse.visibleArea;
    let newArea = visibleAreaResponse.new;

    if (newArea) {
      log(`new area`);
      visibleContainers.push(visibleArea);
    }

    // Create the decoration element
    let itemContainer = document.createElement("div");
    itemContainer.setAttribute("id", item.id);
    itemContainer.setAttribute("data-style", item.decoration.style);
    itemContainer.style.setProperty("pointer-events", "none");

    // Adjust the position of the decoration relative to the container (page)
    // let xOffset =
    //   boundingRect.left - pageIndex * viewportWidth + window.scrollX; // Relative position within the page
    let xOffset = window.scrollX - pageIndex * viewportWidth;
    // let yOffset = boundingRect.top + window.scrollY;

    let scrollingElement = document.scrollingElement;
    let yOffset = scrollingElement.scrollTop;

    // log(`visible area :: bounding rect left: ${boundingRect.left}`);
    // log(`visible area :: page index: ${pageIndex}`);
    // log(`visible area :: viewport width: ${viewportWidth}`);
    // log(`visible area :: window screen x: ${window.scrollX}`);

    log(`yoffset: ${yOffset}`);

    // const computedStyle = window.getComputedStyle(item.range);
    // log(`computed style width: ${computedStyle.width}`);
    // log(`computed style height: ${computedStyle.height}`);

    // Try to get OCR-corrected rect for positioning
    const ocrRect = getOCRCorrectedRect(item.range);
    let ocrLayout = false;
    let computedLeft = undefined;
    let computedTop = undefined;
    let computedWidth = undefined;
    let computedHeight = undefined;
    let rotationAngle = undefined;

    if (ocrRect) {
      ocrLayout = true;
      computedLeft = ocrRect.left;
      computedTop = ocrRect.top;
      computedWidth = `${ocrRect.width}px`;
      computedHeight = `${ocrRect.height}px`;

      rotationAngle = ocrRect.rotation;
    } else {
      log("No OCR layout detected for this range.");
    }

    // Rally (RR-9369): a word in display type is decorated on its ink. An OCR
    // overlay's box is the word's already.
    const displayRect = ocrRect ? null : displayTypeRect(item.range);
    if (displayRect) {
      boundingRect = displayRect;
    }

    // Position the decoration element inside the page container
    function positionElement(
      element,
      rect,
      boundingRect,
      useOverlayPosition = false
    ) {
      // Always use absolute positioning. The visible-area container has
      // `contain: paint`, which makes it the containing block for both
      // absolute AND fixed descendants, so the resolved position is the same.
      // But WebKit fails to paint absolutely-positioned children (e.g. the
      // underline `.line` divs) of a *fixed* element inside a paint-contained
      // ancestor that is offset from the viewport origin: it renders on the
      // first page but not on any subsequent page. Absolute positioning also
      // makes the coordinates scroll-invariant (see offsets below), so
      // decorations added mid page-turn land on the right spot.
      element.style.position = "absolute";
      log(`style width: ${style.width}`);
      log(`element style width: ${element.style.width}`);
      log(`rect width: ${rect.width}`);
      log(`rect left: ${rect.left}`);
      log(`applying computed width: ${computedWidth}`);

      // Use computed position from text-overlay only if explicitly requested and available
      // For boxes layout with multiple rects, we should use individual rect positions
      let leftPos =
        useOverlayPosition && computedLeft !== undefined
          ? computedLeft
          : rect.left;
      let topPos =
        useOverlayPosition && computedTop !== undefined
          ? computedTop
          : rect.top;

      log(
        `Using position - left: ${leftPos}, top: ${topPos} (useOverlayPosition: ${useOverlayPosition})`
      );

      log(
        "Debug positioning - yOffset:",
        yOffset,
        "leftPos:",
        leftPos,
        "topPos:",
        topPos
      );

      // The rects are viewport-relative while the visible-area container sits
      // at document x = pageIndex * viewportWidth, y = 0. Converting with the
      // current scroll offsets yields container-relative coordinates that stay
      // correct no matter when the decoration is added:
      // left = (docX - scrollX) + (scrollX - pageIndex * viewportWidth)
      //      = docX - pageIndex * viewportWidth
      let finalXOffset = xOffset;
      let finalYOffset = yOffset;

      if (style.width === "wrap") {
        if (
          useOverlayPosition &&
          computedWidth !== undefined &&
          computedHeight !== undefined
        ) {
          element.style.width = `${computedWidth}`;
          element.style.height = `${computedHeight}`;
        } else {
          element.style.width = `${rect.width}px`;
          element.style.height = `${rect.height}px`;
        }

        element.style.left = `${leftPos + finalXOffset}px`;
        element.style.top = `${topPos + finalYOffset}px`;
        log(
          `Set element position - left: ${leftPos + finalXOffset}px, top: ${
            topPos + finalYOffset
          }px`
        );
      } else if (style.width === "viewport") {
        element.style.width = `${viewportWidth}px`;
        element.style.height = `${rect.height}px`;
        element.style.left = `${finalXOffset}px`;
        element.style.top = `${topPos + finalYOffset}px`;
        log(
          `Set element position - left: ${finalXOffset}px, top: ${
            topPos + finalYOffset
          }px`
        );
      } else if (style.width === "bounds") {
        element.style.width = `${boundingRect.width}px`;
        element.style.height = `${rect.height}px`;
        element.style.left = `${boundingRect.left + finalXOffset}px`;
        element.style.top = `${topPos + finalYOffset}px`;
        log(
          `Set element position - left: ${
            boundingRect.left + finalXOffset
          }px, top: ${topPos + finalYOffset}px`
        );
      } else if (style.width === "page") {
        element.style.width = `${viewportWidth}px`;
        element.style.height = `${rect.height}px`;
        element.style.left = `${finalXOffset}px`;
        element.style.top = `${topPos + finalYOffset}px`;
        log(
          `Set element position - left: ${finalXOffset}px, top: ${
            topPos + finalYOffset
          }px`
        );
      }

      if (rotationAngle !== undefined) {
        // Determine whether the element already has a transform or an animation
        // that redefines `transform` in its keyframes. We need the element in
        // the live document for class-based styles to be computable.
        document.body.appendChild(element);
        const computed = window.getComputedStyle(element);
        const hasExistingTransform =
          element.style.transform !== "" || computed.animationName !== "none";
        document.body.removeChild(element);

        if (hasExistingTransform) {
          // Wrap: outer div holds position + rotation so the inner element's
          // animation keyframes (which redefine `transform`) cannot interfere.
          const wrapper = document.createElement("div");
          wrapper.style.position = element.style.position;
          wrapper.style.left = element.style.left;
          wrapper.style.top = element.style.top;
          wrapper.style.width = element.style.width;
          wrapper.style.height = element.style.height;
          wrapper.style.transform = `rotate(${rotationAngle}deg)`;
          wrapper.style.transformOrigin = "center";
          wrapper.style.setProperty("pointer-events", "none");
          log(`Applied rotation via wrapper: ${rotationAngle}deg`);

          element.style.position = "static";
          element.style.left = "";
          element.style.top = "";
          element.style.width = "100%";
          element.style.height = "100%";

          wrapper.append(element);
          return wrapper;
        } else {
          element.style.transform = `rotate(${rotationAngle}deg)`;
          element.style.transformOrigin = "center";
          log(`Applied rotation: ${rotationAngle}deg`);
        }
      }
      return element;
    }

    let elementTemplate;
    try {
      let template = document.createElement("template");
      template.innerHTML = item.decoration.element.trim();
      elementTemplate = template.content.firstElementChild;
    } catch (error) {
      logErrorMessage(
        `Invalid decoration element "${item.decoration.element}": ${error.message}`
      );
      return;
    }

    log(`style layout: ${style.layout}`);
    try {
      // Rally (RR-9729): an underline under a word set on a curve follows the
      // curve, one turned piece per letter (`curvedWordUnderline`).
      const curve =
        style.layout === "boxes" &&
        !displayRect &&
        !ocrLayout &&
        /underline/.test(item.decoration.style)
          ? curvedWordUnderline(item.range)
          : null;
      // Rally (RR-9729): a highlight over such a word follows the curve too:
      // one box over the word, clipped to a band along its letters. One shape,
      // so a see-through highlight has no darker seams.
      const outline =
        !curve &&
        style.layout === "boxes" &&
        !displayRect &&
        !ocrLayout &&
        /highlight/.test(item.decoration.style)
          ? curvedWordOutline(item.range)
          : null;
      if (outline) {
        const left = Math.min(...outline.map((point) => point.x));
        const top = Math.min(...outline.map((point) => point.y));
        const right = Math.max(...outline.map((point) => point.x));
        const bottom = Math.max(...outline.map((point) => point.y));
        const shape = elementTemplate.cloneNode(true);
        shape.style.setProperty("pointer-events", "none");
        positionElement(
          shape,
          { left, top, width: right - left, height: bottom - top },
          boundingRect,
          false
        );
        shape.style.margin = "0";
        shape.style.padding = "0";
        shape.style.borderRadius = "0";
        const polygon = `polygon(${outline
          .map((point) => `${point.x - left}px ${point.y - top}px`)
          .join(", ")})`;
        shape.style.clipPath = polygon;
        shape.style.webkitClipPath = polygon;
        itemContainer.append(shape);
      } else if (curve) {
        // An animated underline (the shake, the moving one) moves as one line,
        // along the word's own direction (its first point to its last): the
        // template's animation goes on a group holding the pieces, turned that
        // way, and the pieces are only turned. Pieces animated one by one came
        // apart; the whole line moved sideways cut into the curve's steep end.
        const first = curve[0].start;
        const last = curve[curve.length - 1].end;
        const direction = Math.atan2(last.y - first.y, last.x - first.x);
        const frame = document.createElement("div");
        const group = document.createElement("div");
        for (const element of [frame, group]) {
          // Sized like the page's area: WebKit paints nothing of a zero-size
          // animated group's pieces in that `contain: paint` area.
          element.style.position = "absolute";
          element.style.left = "0";
          element.style.top = "0";
          element.style.width = "100%";
          element.style.height = "100%";
          element.style.setProperty("pointer-events", "none");
        }
        frame.style.transformOrigin = "0 0";
        frame.style.transform = `rotate(${direction}rad)`;
        const sample = elementTemplate.cloneNode(true);
        document.body.appendChild(sample);
        const animation = window.getComputedStyle(sample);
        if (animation.animationName && animation.animationName !== "none") {
          for (const property of [
            "animationName",
            "animationDuration",
            "animationTimingFunction",
            "animationDelay",
            "animationIterationCount",
            "animationDirection",
            "animationFillMode",
          ]) {
            group.style[property] = animation[property];
          }
        }
        document.body.removeChild(sample);
        frame.append(group);
        itemContainer.append(frame);
        // Points of the page's area into the turned frame.
        const cos = Math.cos(-direction);
        const sin = Math.sin(-direction);
        for (const piece of curve) {
          const dx = piece.end.x - piece.start.x;
          const dy = piece.end.y - piece.start.y;
          const length = Math.hypot(dx, dy);
          if (length === 0) {
            continue;
          }
          // Each piece a little longer, so the turns leave no gap; drawn just
          // below the letters' edge (on the right of the reading direction).
          const width = length + 2 * curvedUnderlineOverlap;
          const centerX =
            (piece.start.x + piece.end.x) / 2 -
            (dy / length) * (curvedUnderlineThickness / 2) +
            xOffset;
          const centerY =
            (piece.start.y + piece.end.y) / 2 +
            (dx / length) * (curvedUnderlineThickness / 2) +
            yOffset;
          const turnedX = centerX * cos - centerY * sin;
          const turnedY = centerX * sin + centerY * cos;
          const line = elementTemplate.cloneNode(true);
          line.style.setProperty("pointer-events", "none");
          positionElement(
            line,
            {
              left: turnedX - xOffset - width / 2,
              top: turnedY - yOffset - curvedUnderlineThickness / 2,
              width,
              height: curvedUnderlineThickness,
            },
            boundingRect,
            false
          );
          line.style.margin = "0";
          line.style.animation = "none";
          line.style.transformOrigin = "center";
          line.style.transform = `rotate(${Math.atan2(dy, dx) - direction}rad)`;
          group.append(line);
        }
      } else if (style.layout === "boxes") {
        let doNotMergeHorizontallyAlignedRects = true;
        let clientRects = displayRect
          ? [displayRect]
          : getClientRectsNoOverlap(
              item.range,
              doNotMergeHorizontallyAlignedRects
            );

        clientRects = clientRects.sort((r1, r2) => {
          if (r1.top < r2.top) {
            return -1;
          } else if (r1.top > r2.top) {
            return 1;
          } else {
            return 0;
          }
        });

        log(`client rects: ${clientRects.length} for ${item.range}`);

        if (ocrLayout && clientRects.length > 1) {
          // Multi-rect OCR: get the corrected rect for each text-overlay
          let ocrRects = getAllOCRCorrectedRects(item.range);
          if (ocrRects && ocrRects.length > 0) {
            for (let ocrRectItem of ocrRects) {
              computedLeft = ocrRectItem.left;
              computedTop = ocrRectItem.top;
              computedWidth = `${ocrRectItem.width}px`;
              computedHeight = `${ocrRectItem.height}px`;
              rotationAngle = ocrRectItem.rotation;

              const line = elementTemplate.cloneNode(true);
              line.style.setProperty("pointer-events", "none");
              itemContainer.append(
                positionElement(line, ocrRectItem, boundingRect, true)
              );
            }
          } else {
            for (let clientRect of clientRects) {
              const line = elementTemplate.cloneNode(true);
              line.style.setProperty("pointer-events", "none");
              itemContainer.append(
                positionElement(line, clientRect, boundingRect, false)
              );
            }
          }
        } else {
          let useOverlay = clientRects.length === 1 && ocrLayout;

          for (let clientRect of clientRects) {
            const line = elementTemplate.cloneNode(true);
            line.style.setProperty("pointer-events", "none");
            itemContainer.append(
              positionElement(line, clientRect, boundingRect, useOverlay)
            );
          }
        }
      } else if (style.layout === "bounds") {
        const bounds = elementTemplate.cloneNode(true);
        bounds.style.setProperty("pointer-events", "none");
        // Use overlay position for bounds layout when available
        itemContainer.append(
          positionElement(bounds, boundingRect, boundingRect, ocrLayout)
        );
      }
    } catch (error) {
      logErrorMessage(`Error calculating position: ${error.message}`);
      if (postMessage) {
        webkit.messageHandlers.decorationRect.postMessage({
          id: item.decoration.id,
          group: groupName,
          rect: null,
          ocrLayout: false,
        });
      }
      return;
    }

    // Add the decoration to the corresponding visible area container (page)
    visibleArea.append(itemContainer);
    item.container = itemContainer;

    if (postMessage) {
      webkit.messageHandlers.decorationRect.postMessage({
        id: item.decoration.id,
        group: groupName,
        rect: toNativeRect(boundingRect),
        ocrLayout: ocrLayout,
      });
    }
  }

  /**
   * Returns the group container element, after making sure it exists.
   */
  function requireContainer() {
    if (!container) {
      container = document.createElement("div");
      container.id = groupId;
      container.dataset.group = groupName;
      container.style.pointerEvents = "none";
      container.classList.add("my-general-container");

      requestAnimationFrame(function () {
        if (container != null) {
          document.body.append(container);
        }
      });
    }
    return container;
  }

  function applyContainmentToArea(pageIndex) {
    let viewportWidth = window.innerWidth;
    let visibleAreaLeft = pageIndex * viewportWidth; // Each page is one viewport width in size
    let visibleAreaId = `visible-area-${pageIndex}`;

    let newArea = false;
    let visibleArea = null;

    for (const container of visibleContainers) {
      if (container.id === visibleAreaId) {
        visibleArea = container;
        log(`using container from array: ${container.id}`);
        break;
      }
    }

    if (!visibleArea) {
      // Check if the visible area for this page already exists
      visibleArea = document.querySelector(`#${visibleAreaId}`);

      if (!visibleArea) {
        // Create a new container for the visible area (this page)
        visibleArea = document.createElement("div");
        visibleArea.classList.add("visible-area");
        visibleArea.setAttribute("id", visibleAreaId);
        visibleArea.style.position = "absolute";
        visibleArea.style.left = `${visibleAreaLeft}px`;
        visibleArea.style.top = `0px !important`; //`${yOffset}px`;
        visibleArea.style.marginTop = `0px`;
        visibleArea.style.width = `${viewportWidth}px`;
        visibleArea.style.height = `${window.innerHeight}px`;
        visibleArea.style.pointerEvents = "none"; // Allow interactions to pass through
        visibleArea.style.zIndex = "999"; // Make sure it's above the content but below any UI
        document.body.appendChild(visibleArea);

        newArea = true;
      }
    }

    return { visibleArea: visibleArea, new: newArea };
  }

  /**
   * Removes the group container.
   */
  function clearContainer() {
    if (container) {
      container.remove();
      container = null;
    }
  }

  return {
    add,
    addEnhanced,
    remove,
    update,
    clear,
    clearEnhanced,
    clearAllEnhanced,
    items,
    requestLayout,
    isActivable,
    setActivable,
  };
}

window.addEventListener(
  "load",
  function () {
    // Will relayout all the decorations when the document body is resized.
    const body = document.body;
    var lastSize = { width: 0, height: 0 };
    const observer = new ResizeObserver(() => {
      if (
        lastSize.width === body.clientWidth &&
        lastSize.height === body.clientHeight
      ) {
        return;
      }
      lastSize = {
        width: body.clientWidth,
        height: body.clientHeight,
      };

      groups.forEach(function (group) {
        group.requestLayout();
      });
    });
    observer.observe(body);
  },
  false
);
