//
//  Copyright 2025 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

import { log as logNative, logError, getOCRCorrectedRect } from "./utils";
import { toNativeRect } from "./rect";
import { textRangeOfSelection } from "./first-letter-selection";
import { TextRange } from "./vendor/hypothesis/anchoring/text-range";

// Polyfill for iOS 12
import matchAll from "string.prototype.matchall";
matchAll.shim();

const debug = true;

/**
 * Rally (RR-5038): clears the selection of `win` and of every frame in it.
 * A fixed-layout page is an iframe of the spread's page (`fxl-spread-one.html`),
 * so a word selected on it is selected in that frame: clearing only the spread's
 * window, as the navigator did, left it selected (and its menu handles shown)
 * after "Start Here".
 */
export function clearSelection(win = window) {
  try {
    win.getSelection()?.removeAllRanges();
  } catch (error) {
    // A frame from another origin: its selection is not ours to clear.
  }
  for (let i = 0; i < win.frames.length; i++) {
    clearSelection(win.frames[i]);
  }
}

export function getCurrentSelection() {
  if (!readium.link) {
    return null;
  }
  const href = readium.link.href;
  if (!href) {
    return null;
  }
  const text = getCurrentSelectionText();
  if (!text) {
    return null;
  }
  const rect = getSelectionRect();
  return { href, text, rect };
}

// We're only interested in the rect at this stage
export function getCurrentSelectionLazy() {
  if (!readium.link) {
    return null;
  }
  const href = readium.link.href;
  if (!href) {
    return null;
  }
  const selection = window.getSelection();

  if (!selection) {
    return null;
  }
  const highlight = bookTextOfSelection(selection);
  const before = "";
  const after = "";
  const text = { highlight, before, after };
  const rect = getSelectionRect();
  return { href, text, rect };
}

/**
 * Rally (RR-2902): the selected words as the book holds them, as
 * `getCurrentSelectionText` takes them. The navigator keeps this lazy
 * selection until the full one arrives, which can take long in a big chapter
 * on a slow device: "Start Here" tapped meanwhile looked for the text as drawn
 * ("WHEN" in `text-transform: uppercase`), which the book does not hold.
 */
export function bookTextOfSelection(selection) {
  if (selection.rangeCount !== 1 || selection.isCollapsed) {
    return selection.toString() ?? "";
  }
  return textRangeOfSelection(selection.getRangeAt(0)).toString();
}

function getSelectionRect() {
  try {
    let sel = window.getSelection();
    if (!sel) {
      return;
    }
    let range = sel.getRangeAt(0);

    // Try to get OCR-corrected rect first (for scaled images)
    const ocrRect = getOCRCorrectedRect(range);
    if (ocrRect) {
      return toNativeRect(ocrRect);
    }

    // Fallback to standard rect for non-OCR content. Rally (RR-9800): WebKit's,
    // also in the text of a `::first-letter` drop cap. Before iOS 27 WebKit
    // measures a range there one letter too far along (RR-6184), but the range
    // of a selection made there is one letter early by the same mistake: with
    // "name" highlighted, the selection holds " nam". WebKit's rect is where it
    // draws the highlight; measuring the range right (`rangeBoundingRect`) put
    // the rect a letter before it.
    return toNativeRect(range.getBoundingClientRect());
  } catch (e) {
    logError(e);
    return null;
  }
}

function getCurrentSelectionText() {
  const selection = window.getSelection();
  if (!selection) {
    return undefined;
  }
  if (selection.isCollapsed) {
    return undefined;
  }
  let highlight = selection.toString();

  log(`selection highlight: ${highlight}`);
  let cleanHighlight = highlight
    .trim()
    .replace(/\n/g, " ")
    .replace(/\s\s+/g, " ");

  log(`selection clean highlight: ${cleanHighlight}`);

  if (cleanHighlight.length === 0) {
    return undefined;
  }
  if (!selection.anchorNode || !selection.focusNode) {
    return undefined;
  }

  // const range0 = window.getSelection().getRangeAt(0);
  // const element =
  //   range0.commonAncestorContainer.nodeType === 1
  //     ? range0.commonAncestorContainer
  //     : range0.commonAncestorContainer.parentElement;
  // const style = window.getComputedStyle(element);
  // log(`opacity: ${style.opacity}`);
  //
  // if (Number(style.opacity) === 0) {
  //   selection.removeAllRanges();
  //   return undefined;
  // }

  const range =
    selection.rangeCount === 1
      ? selection.getRangeAt(0)
      : createOrderedRange(
          selection.anchorNode,
          selection.anchorOffset,
          selection.focusNode,
          selection.focusOffset
        );
  if (!range || range.collapsed) {
    log("$$$$$$$$$$$$$$$$$ CANNOT GET NON-COLLAPSED SELECTION RANGE?!");
    return undefined;
  }

  // Rally: before iOS 27, a selection in a drop cap's text holds offsets a
  // letter early; the text around it is taken from where it really is.
  const textRange = textRangeOfSelection(range);
  // Rally (RR-2902): the highlight is the book's text, as the text around it
  // is (`getTextFrom`). The selection's own text is the text as drawn: in
  // `text-transform: uppercase` ("Stories of the Saints", 9781523503940: each
  // saint's first words, `<span class="T1-lead-in">When Polycarp </span>`) it
  // was "WHEN", which the book's text does not hold, so "Start Here" on it
  // started at the chapter's start.
  highlight = textRange.toString();
  return getTextFrom(highlight, textRange);
}

export function getTextFrom(highlight, range) {
  // Generate the text by traversing the document and replacing <br> with \n
  let node = document.body.firstChild;
  let fullText = "";

  function processElement(element) {
    if (element.nodeType === Node.TEXT_NODE) {
      fullText += element.textContent;
    }
  }

  function processNode(node) {
    if (node.childNodes.length > 0) {
      let child = node.firstChild;
      while (child) {
        processNode(child);
        child = child.nextSibling;
      }
    } else {
      processElement(node);
    }
  }

  while (node) {
    processNode(node);
    node = node.nextSibling;
  }

  log(`full text: ${fullText}`);

  // Now calculate offsets in the new fullText, including newline characters
  const originalText = document.body.textContent;

  // Adjust range start and end offsets by counting characters that were altered in the new text
  let rangeStartOffset = 0;
  let rangeEndOffset = 0;
  let originalStart = TextRange.fromRange(range).relativeTo(document.body).start
    .offset;
  let originalEnd = TextRange.fromRange(range).relativeTo(document.body).end
    .offset;

  // Traverse original text and fullText at the same time to find the correct offsets
  for (
    let i = 0, j = 0;
    i < originalText.length && j < fullText.length;
    i++, j++
  ) {
    // Match characters between original and fullText
    if (originalText[i] !== fullText[j]) {
      if (fullText[j] === "\n") {
        // Skip newline added in fullText for <br> in original HTML
        i--; // stay at the same position in originalText
      } else if (originalText[i] === "\n") {
        j--; // skip newline in originalText
      }
    }

    // Set the start and end offsets when we reach the selection start and end in the original text
    if (i === originalStart) {
      rangeStartOffset = j;
    }
    if (i === originalEnd) {
      rangeEndOffset = j;
      break;
    }
  }

  const snippetLength = 200;

  // Compute the text before the highlight
  let before = fullText.slice(
    Math.max(0, rangeStartOffset - snippetLength),
    rangeStartOffset
  );
  let firstWordStart = before.search(/\P{L}\p{L}/gu);
  if (firstWordStart !== -1) {
    before = before.slice(firstWordStart + 1);
  }

  // Compute the text after the highlight
  let after = fullText.slice(
    rangeEndOffset,
    Math.min(fullText.length, rangeEndOffset + snippetLength)
  );
  let lastWordEnd = Array.from(after.matchAll(/\p{L}\P{L}/gu)).pop();
  if (lastWordEnd !== undefined && lastWordEnd.index > 1) {
    after = after.slice(0, lastWordEnd.index + 1);
  }

  log(`before: ${before}`);
  log(`highlight: ${highlight}`);
  log(`after: ${after}`);

  // Return the correctly synchronized highlight, before, and after
  return { highlight, before, after };
}

function createOrderedRange(startNode, startOffset, endNode, endOffset) {
  const range = new Range();
  range.setStart(startNode, startOffset);
  range.setEnd(endNode, endOffset);
  if (!range.collapsed) {
    return range;
  }
  log(">>> createOrderedRange COLLAPSED ... RANGE REVERSE?");
  const rangeReverse = new Range();
  rangeReverse.setStart(endNode, endOffset);
  rangeReverse.setEnd(startNode, startOffset);
  if (!rangeReverse.collapsed) {
    log(">>> createOrderedRange RANGE REVERSE OK.");
    return range;
  }
  log(">>> createOrderedRange RANGE REVERSE ALSO COLLAPSED?!");
  return undefined;
}

export function convertRangeInfo(document, rangeInfo) {
  const startElement = document.querySelector(
    rangeInfo.startContainerElementCssSelector
  );
  if (!startElement) {
    log("^^^ convertRangeInfo NO START ELEMENT CSS SELECTOR?!");
    return undefined;
  }
  let startContainer = startElement;
  if (rangeInfo.startContainerChildTextNodeIndex >= 0) {
    if (
      rangeInfo.startContainerChildTextNodeIndex >=
      startElement.childNodes.length
    ) {
      log(
        "^^^ convertRangeInfo rangeInfo.startContainerChildTextNodeIndex >= startElement.childNodes.length?!"
      );
      return undefined;
    }
    startContainer =
      startElement.childNodes[rangeInfo.startContainerChildTextNodeIndex];
    if (startContainer.nodeType !== Node.TEXT_NODE) {
      log("^^^ convertRangeInfo startContainer.nodeType !== Node.TEXT_NODE?!");
      return undefined;
    }
  }
  const endElement = document.querySelector(
    rangeInfo.endContainerElementCssSelector
  );
  if (!endElement) {
    log("^^^ convertRangeInfo NO END ELEMENT CSS SELECTOR?!");
    return undefined;
  }
  let endContainer = endElement;
  if (rangeInfo.endContainerChildTextNodeIndex >= 0) {
    if (
      rangeInfo.endContainerChildTextNodeIndex >= endElement.childNodes.length
    ) {
      log(
        "^^^ convertRangeInfo rangeInfo.endContainerChildTextNodeIndex >= endElement.childNodes.length?!"
      );
      return undefined;
    }
    endContainer =
      endElement.childNodes[rangeInfo.endContainerChildTextNodeIndex];
    if (endContainer.nodeType !== Node.TEXT_NODE) {
      log("^^^ convertRangeInfo endContainer.nodeType !== Node.TEXT_NODE?!");
      return undefined;
    }
  }
  return createOrderedRange(
    startContainer,
    rangeInfo.startOffset,
    endContainer,
    rangeInfo.endOffset
  );
}

export function location2RangeInfo(location) {
  const locations = location.locations;
  const domRange = locations.domRange;
  const start = domRange.start;
  const end = domRange.end;

  return {
    endContainerChildTextNodeIndex: end.textNodeIndex,
    endContainerElementCssSelector: end.cssSelector,
    endOffset: end.offset,
    startContainerChildTextNodeIndex: start.textNodeIndex,
    startContainerElementCssSelector: start.cssSelector,
    startOffset: start.offset,
  };
}

function log() {
  if (debug) {
    logNative.apply(null, arguments);
  }
}
