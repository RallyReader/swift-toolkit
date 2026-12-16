//
//  Copyright 2025 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

// Catch JS errors to log them in the app.

import { TextQuoteAnchor } from "./vendor/hypothesis/anchoring/types";
import {
  getCurrentSelection,
  getCurrentSelectionLazy,
  getTextFrom,
} from "./selection";
import { getClientRectsNoOverlap, toNativeRect } from "./rect";
import { isZeroWidthOnly, wordSpans } from "./word-spans";
import { displayTypeRect, wordRect } from "./display-type";
import { clipsTextAway, drawsNoText, drawsOrnaments } from "./hidden-text";

/**
 * Least Recently Used Cache with a limit wraping a Map object
 * The LRUCache constructor takes a limit argument which specifies the maximum number of items the cache can hold.
 * The get method removes and re-adds an item to ensure it's marked as the most recently used.
 * The set method checks the size of the cache, and removes the least recently used item if necessary before adding the new item.
 * The clear method clears the cache.
 */
class LRUCache {
  constructor(limit = 100) {
    // Default limit of 100 items
    this.limit = limit;
    this.map = new Map();
  }

  get(key) {
    if (!this.map.has(key)) return undefined;

    // Remove and re-add to ensure this item is the most recently used
    const value = this.map.get(key);
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key, value) {
    if (this.map.size >= this.limit) {
      // Remove the least recently used item
      const firstKey = this.map.keys().next().value;
      this.map.delete(firstKey);
    }
    this.map.set(key, value);
  }

  clear() {
    this.map.clear();
  }
}

window.addEventListener(
  "error",
  function (event) {
    webkit.messageHandlers.logError.postMessage({
      message: event.message,
      filename: event.filename,
      line: event.lineno,
    });
  },
  false
);

// Notify native code that the page has loaded.
window.addEventListener(
  "load",
  function () {
    var pendingResize;
    const observer = new ResizeObserver(() => {
      if (pendingResize) {
        window.cancelAnimationFrame(pendingResize);
      }

      pendingResize = window.requestAnimationFrame(function () {
        onViewportWidthChanged();
        onScroll();
      });
    });
    observer.observe(document.body);

    // Rally: the cached word rects are stale once the device turns.
    window.addEventListener("orientationchange", function () {
      rectsCache.clear();
    });
  },
  false
);

function onViewportWidthChanged() {
  viewportWidth = window.innerWidth;
  appendVirtualColumnIfNeeded();
  snapCurrentPosition();
}

const virtualPageId = "readium-virtual-page";
const virtualColumnClass = "readium-virtual-column";

/**
 * Rally: removes the virtual columns `appendVirtualColumnIfNeeded` added and
 * returns them, in order, so they can be put back at the end of the body.
 */
export function detachVirtualColumns() {
  const columns = Array.from(
    document.querySelectorAll(`#${virtualPageId}, .${virtualColumnClass}`)
  );
  columns.forEach((column) => column.remove());
  return columns;
}

/**
 * Having an odd number of columns when displaying two columns per screen causes snapping and page
 * turning issues. To fix this, we insert a blank virtual column at the end of the resource.
 *
 * Rally: measured from scratch on every call (the virtual columns removed first), so calling it
 * again gives the same result. Upstream toggled the column (an odd count with the column present
 * removed it), which assumed the column had added one; when it had not, each call flipped it and
 * the count stayed odd. It had not when the resource's last element (a full-page image) overflows
 * into a column of its own: the virtual column lands in that same column. A second one then makes
 * the count even (Junie B. Jones #24, chapter 2, on a 1080 pt wide spread: 9 columns either way).
 */
export function appendVirtualColumnIfNeeded() {
  detachVirtualColumns();
  if (isScrollModeEnabled() || getColumnCountPerScreen() != 2) {
    return;
  }

  function hasOddColCount() {
    var documentWidth = document.scrollingElement.scrollWidth;
    var pageWidth = window.innerWidth;
    var colCount = documentWidth / pageWidth;
    return (Math.round(colCount * 2) / 2) % 1 > 0.1;
  }

  for (var i = 0; i < 2 && hasOddColCount(); i++) {
    var virtualCol = document.createElement("div");
    if (i == 0) {
      virtualCol.setAttribute("id", virtualPageId);
    }
    virtualCol.classList.add(virtualColumnClass);
    virtualCol.style.breakBefore = "column";
    virtualCol.innerHTML = "&#8203;"; // zero-width space
    document.body.appendChild(virtualCol);
  }
}

var lastKnownProgressions;
var ticking = false;
var viewportWidth = 0;

/**
 * First and last progressions in range [0 - 1].
 * Expects an object {first, last}
 */
function notifyProgressions(progressions) {
  webkit.messageHandlers.progressionChanged.postMessage(progressions);
}

window.addEventListener("scroll", onScroll);

function onScroll() {
  if (readium.isFixedLayout) {
    return;
  }

  let root = document.scrollingElement;
  if (isScrollModeEnabled() && !isVerticalWritingMode()) {
    const scrollY = window.scrollY;
    const viewportHeight = window.innerHeight;
    const totalContentHeight = root.scrollHeight;
    lastKnownProgressions = {
      first: scrollY / totalContentHeight,
      last: (scrollY + viewportHeight) / totalContentHeight,
    };
  } else {
    let scrollX = window.scrollX;
    const viewportWidth = window.innerWidth;
    const totalContentWidth = root.scrollWidth;

    if (isRTL()) {
      scrollX = Math.abs(scrollX);
    }
    // Rally: an offset past the last page (see `pageOffset`) shows the last page (RR-9540).
    scrollX = Math.min(scrollX, Math.max(totalContentWidth - viewportWidth, 0));
    lastKnownProgressions = {
      first: scrollX / totalContentWidth,
      last: (scrollX + viewportWidth) / totalContentWidth,
    };
  }

  // Window is hidden
  if (root.scrollWidth === 0 || root.scrollHeight === 0) {
    return;
  }

  if (!ticking) {
    window.requestAnimationFrame(function () {
      notifyProgressions(lastKnownProgressions);
      ticking = false;
    });
  }
  ticking = true;
}

document.addEventListener(
  "selectionchange",
  debounce(50, function () {
    const currentSelection = getCurrentSelectionLazy();
    log(`did calculate current selection`);
    webkit.messageHandlers.selectionRectChanged.postMessage(currentSelection);
  })
);

// This is temporary fix; not ideal
// First we read the rect so that the gesture does not timeout
// Calculating the Text can take a long time in big chapters on slow devices
document.addEventListener(
  "selectionchange",
  debounce(100, function () {
    const currentSelection = getCurrentSelection();
    log(`did calculate current selection`);
    webkit.messageHandlers.selectionChanged.postMessage(currentSelection);
  })
);

export function getColumnCountPerScreen() {
  return parseInt(
    window
      .getComputedStyle(document.documentElement)
      .getPropertyValue("column-count")
  );
}

export function isScrollModeEnabled() {
  const style = document.documentElement.style;
  return style.getPropertyValue("--USER__view").trim() == "readium-scroll-on";
}

export function isVerticalWritingMode() {
  const writingMode = window
    .getComputedStyle(document.documentElement)
    .getPropertyValue("writing-mode");
  return writingMode.startsWith("vertical");
}

export function isRTL() {
  const style = window.getComputedStyle(document.documentElement);
  return (
    style.getPropertyValue("direction") == "rtl" ||
    style.getPropertyValue("writing-mode") == "vertical-rl"
  );
}

// Scroll to the given TagId in document and snap.
export function scrollToId(id, animated) {
  let element = document.getElementById(id);
  if (!element) {
    return false;
  }

  scrollToRect(element.getBoundingClientRect(), animated);
  return true;
}

// Position must be in the range [0 - 1], 0-100%.
export function scrollToPosition(position, dir, animated) {
  if (position < 0 || position > 1) {
    console.error(
      `Expected a valid progression in scrollToPosition, got ${position}`
    );
    return;
  }

  if (isScrollModeEnabled()) {
    if (!isVerticalWritingMode()) {
      let offset = document.scrollingElement.scrollHeight * position;
      scrollTo({ top: offset, animated });
    } else {
      let offset = document.scrollingElement.scrollWidth * position;
      scrollTo({ left: -offset, animated });
    }
  } else {
    var documentWidth = document.scrollingElement.scrollWidth;
    var factor = dir == "rtl" ? -1 : 1;
    let offset = pageOffset(documentWidth * position, documentWidth);
    scrollTo({ left: offset * factor, animated });
  }
}

/**
 * Rally: the left offset (its magnitude in RTL) of the page showing `offset`, never past the last
 * page. The end of a resource (`scrollToPosition(1)`, where the navigator preloads the resource
 * before the one shown) was the whole width, a page past the last: WebKit could report that offset,
 * and the first visible progression was then 1, the next resource's start. Turned back to, a
 * one-page cover read "Page 1", "3%" (RR-9540).
 */
function pageOffset(offset, documentWidth) {
  const pageWidth = window.innerWidth;
  const lastPage = Math.max(documentWidth - pageWidth, 0);
  const snapped = Math.floor((offset + 1) / pageWidth) * pageWidth;
  return Math.min(Math.max(snapped, 0), lastPage);
}

// Scrolls to the first occurrence of the given text snippet.
//
// The expected text argument is a Locator object, as defined here:
// https://readium.org/architecture/models/locators/
export function scrollToLocator(locator, animated) {
  let range = rangeFromLocator(locator);
  if (!range) {
    return false;
  }
  return scrollToRange(range, animated);
}

export function rectFromLocator(locator) {
  let range = rangeFromLocator(locator);
  if (!range) {
    return null;
  }

  // Try to get OCR-corrected rect first
  const ocrRect = getOCRCorrectedRect(range);
  if (ocrRect) {
    return toNativeRect(ocrRect);
  }

  // Rally (RR-9369): a word in display type is where its ink is.
  return toNativeRect(wordRect(range));
}

/**
 * Computes the rect actually painted by an element's CSS background image.
 *
 * Fixed-layout pages often draw the page scan as a background image that does
 * not fill the whole element — e.g. a single cover/back-cover page centered in
 * a full-spread container (`background-size: 554px 717px; background-position:
 * center center` inside a 1108px-wide div). OCR overlay percentages are
 * relative to the page image, so decorations must be resolved against the
 * painted image rect, not the element rect.
 *
 * Returns null when there is no background image or when background-size
 * doesn't resolve to explicit pixel values (auto/cover/contain).
 */
function getPaintedBackgroundImageRect(element) {
  const style = window.getComputedStyle(element);
  if (!style.backgroundImage || style.backgroundImage === "none") {
    return null;
  }

  const sizeMatch = style.backgroundSize.match(/^([\d.]+)px\s+([\d.]+)px$/);
  if (!sizeMatch) {
    return null;
  }
  const imageWidth = parseFloat(sizeMatch[1]);
  const imageHeight = parseFloat(sizeMatch[2]);
  if (!(imageWidth > 0) || !(imageHeight > 0)) {
    return null;
  }

  const elementRect = element.getBoundingClientRect();

  // Percentage background-position resolves against (area size - image size).
  function resolveOffset(component, extent) {
    if (component.endsWith("%")) {
      return (extent * parseFloat(component)) / 100;
    }
    return parseFloat(component) || 0;
  }

  const positions = style.backgroundPosition.split(" ");
  const offsetX = resolveOffset(
    positions[0] || "0%",
    elementRect.width - imageWidth
  );
  const offsetY = resolveOffset(
    positions[1] || "0%",
    elementRect.height - imageHeight
  );

  const left = elementRect.left + offsetX;
  const top = elementRect.top + offsetY;
  return {
    left,
    top,
    right: left + imageWidth,
    bottom: top + imageHeight,
    width: imageWidth,
    height: imageHeight,
  };
}

/**
 * Returns the rect defining the OCR coordinate space for an ocr-container:
 * - the img element's rect if one is present (handles scaled images);
 * - otherwise the container's own rect;
 * - when the container collapses to 0x0 (all children position:absolute),
 *   the painted page image rect of the first non-overlay child with real
 *   dimensions — typically the page reference div.
 */
function getOCRContainerRect(ocrContainer) {
  const img = ocrContainer.querySelector("img");
  if (img) {
    return img.getBoundingClientRect();
  }

  let containerRect = ocrContainer.getBoundingClientRect();
  if (containerRect.width <= 1 || containerRect.height <= 1) {
    for (const child of ocrContainer.children) {
      if (child.classList.contains("text-overlay")) continue;
      const childRect = child.getBoundingClientRect();
      if (childRect.width > 0 && childRect.height > 0) {
        containerRect = getPaintedBackgroundImageRect(child) || childRect;
        break;
      }
    }
  }
  return containerRect;
}

/**
 * Calculates the corrected rect for OCR text-overlay elements.
 * OCR text overlays use percentage-based positioning relative to a reference size,
 * which can be either:
 * - An image's natural size (if an img element is present and may be scaled)
 * - The ocr-container's size (if no image, container defines the coordinate space)
 *
 * This function calculates the correct position accounting for scaling/sizing differences.
 *
 * @param {Range} range - The DOM range to analyze
 * @returns {Object|null} A DOMRect-like object with corrected coordinates, or null if not OCR content
 */
export function getOCRCorrectedRect(range) {
  if (!range) {
    return null;
  }

  // Get the DOM node from the range
  let startNode = range.startContainer;

  // If the startNode is a text node, go up to its parent element
  if (startNode.nodeType === Node.TEXT_NODE) {
    startNode = startNode.parentElement;
  }

  // Check if we're in a text-overlay element
  const textOverlayElement = startNode.closest(".text-overlay");
  if (!textOverlayElement) {
    // Not OCR content, return null to use standard rect
    return null;
  }

  // Find the parent ocr-container
  const ocrContainer = textOverlayElement.closest(".ocr-container");
  if (!ocrContainer) {
    return null;
  }

  const containerRect = getOCRContainerRect(ocrContainer);

  // Extract the percentage values from the text-overlay's inline style
  const styleTop = textOverlayElement.style.top;
  const styleLeft = textOverlayElement.style.left;
  const styleWidth = textOverlayElement.style.width;
  const styleHeight = textOverlayElement.style.height;

  // Parse percentages and calculate actual pixel positions on the container
  if (
    styleTop &&
    styleLeft &&
    styleTop.includes("%") &&
    styleLeft.includes("%") &&
    styleWidth &&
    styleHeight &&
    styleWidth.includes("%") &&
    styleHeight.includes("%")
  ) {
    const topPercent = parseFloat(styleTop) / 100;
    const leftPercent = parseFloat(styleLeft) / 100;
    const widthPercent = parseFloat(styleWidth) / 100;
    const heightPercent = parseFloat(styleHeight) / 100;

    // Calculate position and dimensions based on the container (image or ocr-container)
    const scaledTop = containerRect.top + containerRect.height * topPercent;
    const scaledLeft = containerRect.left + containerRect.width * leftPercent;
    const scaledWidth = containerRect.width * widthPercent;
    const scaledHeight = containerRect.height * heightPercent;

    let rotation = undefined;
    const inlineTransform = textOverlayElement.style.transform;
    if (inlineTransform) {
      const rotateMatch = inlineTransform.match(/rotate\(([-\d.]+)deg\)/);
      if (rotateMatch) {
        rotation = parseFloat(rotateMatch[1]);
      }
    }

    // Return a DOMRect-like object
    return {
      left: scaledLeft,
      top: scaledTop,
      right: scaledLeft + scaledWidth,
      bottom: scaledTop + scaledHeight,
      width: scaledWidth,
      height: scaledHeight,
      x: scaledLeft,
      y: scaledTop,
      rotation,
    };
  }

  return null;
}

/**
 * Returns an array of OCR-corrected rects — one per text-overlay element
 * that the given range intersects. Each rect includes an optional rotation.
 * Returns null if the range is not inside OCR content.
 */
export function getAllOCRCorrectedRects(range) {
  if (!range) return null;

  let startNode = range.startContainer;
  if (startNode.nodeType === Node.TEXT_NODE) {
    startNode = startNode.parentElement;
  }

  const textOverlay = startNode.closest(".text-overlay");
  if (!textOverlay) return null;

  const ocrContainer = textOverlay.closest(".ocr-container");
  if (!ocrContainer) return null;

  const containerRect = getOCRContainerRect(ocrContainer);

  if (containerRect.width <= 1 || containerRect.height <= 1) return null;

  const allOverlays = ocrContainer.querySelectorAll(".text-overlay");
  const rects = [];

  for (const overlay of allOverlays) {
    if (!range.intersectsNode(overlay)) continue;

    const styleTop = overlay.style.top;
    const styleLeft = overlay.style.left;
    const styleWidth = overlay.style.width;
    const styleHeight = overlay.style.height;

    if (
      styleTop &&
      styleLeft &&
      styleWidth &&
      styleHeight &&
      styleTop.includes("%") &&
      styleLeft.includes("%") &&
      styleWidth.includes("%") &&
      styleHeight.includes("%")
    ) {
      const topPercent = parseFloat(styleTop) / 100;
      const leftPercent = parseFloat(styleLeft) / 100;
      const widthPercent = parseFloat(styleWidth) / 100;
      const heightPercent = parseFloat(styleHeight) / 100;

      let scaledTop = containerRect.top + containerRect.height * topPercent;
      let scaledLeft = containerRect.left + containerRect.width * leftPercent;
      let scaledWidth = containerRect.width * widthPercent;
      let scaledHeight = containerRect.height * heightPercent;

      // If the range only partially covers this overlay, scale width
      // proportionally and shift left to match the covered portion.
      const fullText = overlay.textContent.trim();
      if (fullText.length > 0) {
        const overlayRange = document.createRange();
        overlayRange.selectNodeContents(overlay);

        const clippedRange = range.cloneRange();
        if (
          clippedRange.compareBoundaryPoints(
            Range.START_TO_START,
            overlayRange
          ) < 0
        ) {
          clippedRange.setStart(
            overlayRange.startContainer,
            overlayRange.startOffset
          );
        }
        if (
          clippedRange.compareBoundaryPoints(Range.END_TO_END, overlayRange) > 0
        ) {
          clippedRange.setEnd(
            overlayRange.endContainer,
            overlayRange.endOffset
          );
        }

        const clippedText = clippedRange.toString().trim();
        if (clippedText.length > 0 && clippedText.length < fullText.length) {
          const beforeRange = overlayRange.cloneRange();
          beforeRange.setEnd(
            clippedRange.startContainer,
            clippedRange.startOffset
          );
          const beforeText = beforeRange.toString().trim();

          const startFraction = beforeText.length / fullText.length;
          const widthFraction = clippedText.length / fullText.length;

          scaledLeft += scaledWidth * startFraction;
          scaledWidth *= widthFraction;
        }
      }

      let rotation = undefined;
      const inlineTransform = overlay.style.transform;
      if (inlineTransform) {
        const rotateMatch = inlineTransform.match(/rotate\(([-\d.]+)deg\)/);
        if (rotateMatch) {
          rotation = parseFloat(rotateMatch[1]);
        }
      }

      rects.push({
        left: scaledLeft,
        top: scaledTop,
        right: scaledLeft + scaledWidth,
        bottom: scaledTop + scaledHeight,
        width: scaledWidth,
        height: scaledHeight,
        x: scaledLeft,
        y: scaledTop,
        rotation,
      });
    }
  }

  return rects.length > 0 ? rects : null;
}

let rectsCache = new LRUCache(10);
export function clientRectFromLocator(locator, reset, cache) {
  const key = JSON.stringify(locator);
  let nativeRect = rectsCache.get(key);

  if (nativeRect !== undefined && reset === 0) {
    log("return cached rect");
    return nativeRect;
  }
  let range = rangeFromLocator(locator);
  if (!range) {
    return null;
  }

  // Try to get OCR-corrected rect first
  const ocrRect = getOCRCorrectedRect(range);
  let rect;

  if (ocrRect) {
    // Use OCR-corrected rect
    rect = ocrRect;
  } else {
    // Use standard rect calculation. Rally (RR-9369): a word in display type
    // is where its ink is, not its font's box (word help points at it).
    rect = displayTypeRect(range) || getClientRectsNoOverlap(range, true)[0];
  }

  nativeRect = toNativeRect(rect);

  if (cache === 1) {
    rectsCache.set(key, nativeRect);
  }

  return nativeRect;
}

export function calculateHorizontalPageRanges() {
  const rangeData = {};
  let node = document.body.firstChild;
  let currentPage = 0;
  let rangeIndex = 0;
  let pageWidth = window.innerWidth;

  // const pagesPerRange = 2;
  let currentTextLength = 0;
  const minCharactersPerRange = 1000;
  let previousElementRect = new DOMRect(0, 0, 0, 0);

  function processElement(element) {
    log("node name " + element.nodeName);
    log("<" + element.textContent + ">");

    let rect;

    let processText = false;
    if (element.nodeType === Node.TEXT_NODE) {
      if (/\S/.test(element.textContent)) {
        processText = true;
        let range = document.createRange();
        range.selectNode(element);
        rect = range.getBoundingClientRect();
      } else {
        log("node text does not have text");
        addTextToRange(element.textContent, rangeIndex);
      }
    } else if (
      element.nodeType === Node.ELEMENT_NODE &&
      element.textContent.length > 0
    ) {
      processText = true;
      rect = element.getBoundingClientRect();
    } else if (element.nodeName === "br") {
      log(`adding br as new line`);
      addTextToRange("\n", rangeIndex);
    }

    if (processText) {
      rect.x += window.scrollX;

      log("rect x: " + rect.x);
      log("rext width: " + rect.width);
      log("current page: " + currentPage);
      log("current text length: " + currentTextLength);
      log("current page x: " + currentPage * pageWidth);
      log("next page x: " + (currentPage + 1) * pageWidth);

      if (rect.x > (currentPage + 1) * pageWidth) {
        const additionalPages = Math.floor(rect.x / pageWidth - currentPage);
        currentPage = currentPage + additionalPages;
        log("increase current page: " + currentPage);

        log("previous rect x: " + previousElementRect.x);
        log("previous rect width: " + previousElementRect.width);

        // if previousElementRect.x + previousElementRect.width is more than curent page x+width, then we compare with next next page max x

        let maxX = previousElementRect.x + previousElementRect.width;
        if (maxX > (currentPage + 1) * pageWidth) {
          maxX = (currentPage + 1) * pageWidth + pageWidth;
        }
        if (currentTextLength >= minCharactersPerRange && maxX < rect.x) {
          rangeIndex++;
          // currentTextLength = 0;
          log("increase range index: " + rangeIndex);
          currentTextLength = element.textContent.length;
          addTextToRange(element.textContent, rangeIndex);
          previousElementRect = rect;
          return;
        }
      }

      if (
        currentTextLength >= minCharactersPerRange &&
        rect.x + rect.width > (currentPage + 1) * pageWidth
      ) {
        log("paragraph does not fit on current page");
        processTextContent(element, element.textContent);
      } else {
        // if (
        //   currentTextLength + element.textContent.length >
        //   minCharactersPerRange
        // ) {
        //   log("paragraph is too big; analyze words");
        //   processTextContent(element, element.textContent);
        // } else {
        log("add entire paragraph");
        currentTextLength += element.textContent.length;
        addTextToRange(element.textContent, rangeIndex);
        // }
      }

      previousElementRect = rect;
    }
  }

  function processTextContent(element, textContent) {
    // Split the text by spaces or dashes, and keep the delimiters
    let words = textContent.split(/(\s|[-–—―‒])/g).filter(Boolean); // Split on spaces or dashes, keeping them as separate tokens
    let removedText = "";
    let removedWord = "";
    let firstPoppedElement = true;
    let remainderDoesNotFitOnNextPage = false;

    let wordBoundingRect = new DOMRect(
      Number.MAX_VALUE, // we use the max possible value for 'x' to make sure it enters the 'while' iterator
      0,
      0,
      0
    );

    // Reduce the element text until it fits the page height
    while (
      wordBoundingRect.x + wordBoundingRect.width >
        (currentPage + 1) * pageWidth &&
      words.length > 0
    ) {
      removedWord = words.pop(); // Remove the last word or delimiter

      log("word: <" + removedWord + ">");

      if (removedWord === " ") {
        removedText = removedWord + removedText;
      } else {
        try {
          let anchor = new TextQuoteAnchor(element, removedWord, {
            prefix: words.join(""), // Join without adding any additional characters
            suffix: removedText.length > 0 ? removedText : "",
          });

          // log("anchor prefix: " + anchor.context.prefix);
          // log("anchor suffix: " + anchor.context.suffix);
          // log("anchor highlight: " + anchor.exact);

          wordBoundingRect = anchor.toRange().getBoundingClientRect();
          wordBoundingRect.x += window.scrollX;
          log("word rect x: " + wordBoundingRect.x);
          log("word rect width: " + wordBoundingRect.width);
          log("current page max x: " + (currentPage + 1) * pageWidth);

          if (
            wordBoundingRect.x + wordBoundingRect.width >
            (currentPage + 1) * pageWidth
          ) {
            removedText = removedWord + removedText;
          }

          if (firstPoppedElement) {
            if (wordBoundingRect.x > (currentPage + 2) * pageWidth) {
              log("text does not fit on the next page");
              remainderDoesNotFitOnNextPage = true;
            }
          }

          firstPoppedElement = false;
        } catch {
          log("could not find range for word");
          // if (removedWord === "") {
          //     removedText = removedText;
          // }
        }
      }
    }

    // If after removing all words it still doesn't fit, start on a new page
    if (
      words.length === 0 &&
      wordBoundingRect.x > (currentPage + 1) * pageWidth
    ) {
      // This should never happen!!!
      log("this should never happen");
      rangeIndex += 1;
      currentPage += 1; // Move to the next page
      //TODO the element must go through the regular processing in this case
      currentTextLength = textContent.length;
      addTextToRange(textContent, rangeIndex);
    } else {
      words.push(removedWord);

      addTextToRange(words.join(""), rangeIndex);
      currentPage += 1;
      rangeIndex += 1;

      // TODO do we need to also check the current text length here????
      if (remainderDoesNotFitOnNextPage) {
        log("remainderDoesNotFitOnNextPage");
        // processTextContent(element, removedText);
      }
      // else {
      currentTextLength = removedText.length;
      addTextToRange(removedText, rangeIndex);
      // }
    }
  }

  function addTextToRange(text, range) {
    const existingText = rangeData[range.toString()];
    if (existingText !== undefined) {
      const newText = existingText + text;
      rangeData[range.toString()] = newText;
    } else {
      rangeData[range.toString()] = text;
    }

    log("adding text: <" + text + ">");
    log("to range index: " + range);
  }

  function processNode(node) {
    log(`process node with name : ${node.nodeName} and type: ${node.nodeType}`);

    // Disabling this until we find a way to integrate this in the app;

    // if (node.nodeType === Node.ELEMENT_NODE && node.textContent.length > 0) {
    //   // Check the opacity of the element
    //   let computedStyle = window.getComputedStyle(node);
    //   let opacity = computedStyle.opacity;

    //   if (opacity === "0") {
    //     log(`Element has opacity 0, skipping processing: ${node.textContent}`);
    //     return;
    //   }
    // }

    // log("process node <" + node.textContent + ">");

    const keys = Object.keys(rangeData);

    if (node.nodeName === "p" && keys.length > 0) {
      const lastKey = keys[keys.length - 1];
      const lastItem = rangeData[lastKey];
      if (!/\s$/.test(lastItem)) {
        log(`appending new line before paragraph`);
        addTextToRange("\n", rangeIndex);
      }
    }

    if (node.childNodes.length > 0) {
      let child = node.firstChild;
      while (child) {
        // log("<         1         >");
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

  return rangeData;
}

function scrollToRange(range, animated) {
  return scrollToRect(range.getBoundingClientRect(), animated);
}

function scrollToRect(rect, animated) {
  if (isScrollModeEnabled()) {
    scrollTo({ top: rect.top + window.scrollY, animated });
  } else {
    scrollTo({ left: snapOffset(rect.left + window.scrollX), animated });
  }

  return true;
}

// Returns false if the page is already at the left-most scroll offset.
export function scrollLeft(dir, animated) {
  var isRTL = dir == "rtl";
  var documentWidth = document.scrollingElement.scrollWidth;
  var pageWidth = window.innerWidth;
  var offset = window.scrollX - pageWidth;
  var minOffset = isRTL ? -(documentWidth - pageWidth) : 0;
  return scrollToOffset(Math.max(offset, minOffset), animated);
}

// Returns false if the page is already scrolled at the right-most scroll
// offset.
export function scrollRight(dir, animated) {
  var isRTL = dir == "rtl";
  var documentWidth = document.scrollingElement.scrollWidth;
  var pageWidth = window.innerWidth;
  var offset = window.scrollX + pageWidth;
  var maxOffset = isRTL ? 0 : documentWidth - pageWidth;
  return scrollToOffset(Math.min(offset, maxOffset), animated);
}

// Scrolls to the given left offset.
// Returns false if the page scroll position is already close enough to the given offset.
function scrollToOffset(offset, animated) {
  var currentOffset = window.scrollX;
  var pageWidth = window.innerWidth;

  // In some case the scrollX cannot reach the position respecting to innerWidth
  var diff = Math.abs(currentOffset - offset) / pageWidth;
  var moved = diff > 0.01;

  if (moved) {
    scrollTo({ left: offset, animated });
  }

  return moved;
}

// Scrolls to the given position.
function scrollTo({ left, top, animated } = {}) {
  document.scrollingElement.scrollTo({
    left,
    top,
    behavior: animated ? "smooth" : "instant",
  });
}

// Snap the offset to the screen width (page width).
function snapOffset(offset) {
  const delta = isRTL() ? -1 : 1;
  const value = offset + delta;
  return value - (value % viewportWidth);
}

function snapCurrentPosition() {
  if (isScrollModeEnabled()) {
    return;
  }
  var currentOffset = window.scrollX;
  var currentOffsetSnapped = snapOffset(currentOffset + 1);

  document.scrollingElement.scrollLeft = currentOffsetSnapped;
}

// Cache the higher level css elements range for faster calculating the word by word dom ranges
let elementRangeCache = new LRUCache(10); // Key: cssSelector, Value: entire element range

// Caches the css element range
function cacheElementRange(cssSelector) {
  const element = document.querySelector(cssSelector);
  if (element) {
    const range = document.createRange();
    range.selectNodeContents(element);
    elementRangeCache.set(cssSelector, range);
  }
}

// Returns a range from a locator; it first searches for the higher level css element in the cache
function rangeFromCachedLocator(locator) {
  const cssSelector = locator.locations.cssSelector;
  const entireRange = elementRangeCache.get(cssSelector);
  if (!entireRange) {
    cacheElementRange(cssSelector);
    return rangeFromCachedLocator(locator);
  }

  const entireText = entireRange.toString();
  let startIndex = 0;
  let foundIndex = -1;

  while (startIndex < entireText.length) {
    const highlightIndex = entireText.indexOf(
      locator.text.highlight,
      startIndex
    );
    if (highlightIndex === -1) {
      break; // No more occurrences of highlight text
    }

    const beforeText = locator.text.before
      ? entireText.slice(
          Math.max(0, highlightIndex - locator.text.before.length),
          highlightIndex
        )
      : "";
    const afterText = locator.text.after
      ? entireText.slice(
          highlightIndex + locator.text.highlight.length,
          highlightIndex +
            locator.text.highlight.length +
            locator.text.after.length
        )
      : "";

    const beforeTextMatches =
      !locator.text.before || locator.text.before.endsWith(beforeText);
    const afterTextMatches =
      !locator.text.after || locator.text.after.startsWith(afterText);

    if (beforeTextMatches && afterTextMatches) {
      // Highlight text from locator was found
      foundIndex = highlightIndex;
      break;
    }

    // Update startIndex for next iteration to search for next occurrence of highlight text
    startIndex = highlightIndex + 1;
  }

  if (foundIndex === -1) {
    throw new Error("Locator range could not be calculated");
  }

  const highlightStartIndex = foundIndex;
  const highlightEndIndex = foundIndex + locator.text.highlight.length;

  const subRange = document.createRange();
  let count = 0;
  let node;
  const nodeIterator = document.createNodeIterator(
    entireRange.commonAncestorContainer, // This should be a Document or DocumentFragment node
    NodeFilter.SHOW_TEXT
  );

  for (node = nodeIterator.nextNode(); node; node = nodeIterator.nextNode()) {
    const nodeEndIndex = count + node.nodeValue.length;
    if (nodeEndIndex > startIndex) {
      break;
    }
    count = nodeEndIndex;
  }

  subRange.setStart(node, highlightStartIndex - count);
  subRange.setEnd(node, highlightEndIndex - count);

  return subRange;
}

export function rangeFromLocator(locator) {
  try {
    let locations = locator.locations;
    let text = locator.text;
    if (text && text.highlight) {
      var root;
      if (locations && locations.cssSelector) {
        try {
          const range = rangeFromCachedLocator(locator);
          return range;
        } catch {
          log("failed getting the range from css selector");
          // root = document.querySelector(locations.cssSelector);
        }
      }

      if (!root) {
        root = document.body;
      }

      let start = null;
      let end = null;

      if (locations) {
        // If there is info about the start and end positions from the client, use that

        if (locations.start !== undefined && locations.end !== undefined) {
          log(`actual start and end: [${locations.start}, ${locations.end}]`);
          start = Math.max(locations.start - 5, 0);
          end = Math.min(locations.end + 5, root.textContent.length);
        }
      }

      let anchor = new TextQuoteAnchor(root, text.highlight, {
        prefix: text.before,
        suffix: text.after,
      });

      log(`approximate start and end: [${start}, ${end}]`);
      return anchor.toRange({}, start, end);
    }

    if (locations) {
      var element = null;

      if (!element && locations.cssSelector) {
        element = document.querySelector(locations.cssSelector);
      }

      if (!element && locations.fragments) {
        for (const htmlId of locations.fragments) {
          element = document.getElementById(htmlId);
          if (element) {
            break;
          }
        }
      }

      if (element) {
        let range = document.createRange();
        range.setStartBefore(element);
        range.setEndAfter(element);
        return range;
      }
    }
  } catch (e) {
    logError(e);
  }

  return null;
}

/**
 * Rally (RR-9948): whether `node` is in text clipped away for screen readers
 * only (`clipsTextAway`, hidden-text.js): it, or an element around it, shows
 * none of it. Such text is never a page's first word, nor marked.
 */
export function isInClippedAwayText(node) {
  let element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  while (element && element !== document.body) {
    const style = getComputedStyle(element);
    const box = element.getBoundingClientRect();
    if (
      clipsTextAway({
        position: style.position,
        clip: style.clip,
        clipPath: style.clipPath || style.webkitClipPath,
        overflow: style.overflow,
        width: box.width,
        height: box.height,
      })
    ) {
      return true;
    }
    element = element.parentElement;
  }
  return false;
}

/**
 * Rally (RR-2905): whether `node` is text drawn as ornaments (`drawsOrnaments`,
 * hidden-text.js), in a font of flourishes: the letters are not read.
 */
export function isInOrnamentText(node) {
  const element =
    node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  return element ? drawsOrnaments(getComputedStyle(element).fontFamily) : false;
}

/** Rally (RR-9323): whether the text of `element` draws nothing (hidden-text.js). */
export function isHiddenText(element) {
  const opacities = [];
  for (let node = element; node; node = node.parentElement) {
    opacities.push(getComputedStyle(node).opacity);
  }
  const style = getComputedStyle(element);
  return drawsNoText({
    opacities,
    color: style.color,
    textFillColor: style.webkitTextFillColor,
    strokeWidth: style.webkitTextStrokeWidth,
    strokeColor: style.webkitTextStrokeColor,
    textShadow: style.textShadow,
    backgrounds: backgroundsAround(element),
  });
}

/**
 * The backgrounds of `element` and of each element around it, for
 * `drawsNoText`, read as it asks for them.
 */
function* backgroundsAround(element) {
  for (let node = element; node; node = node.parentElement) {
    const style = getComputedStyle(node);
    yield {
      // Books set `text` under WebKit's prefix.
      backgroundClip: `${style.backgroundClip || ""} ${
        style.webkitBackgroundClip || ""
      }`,
      backgroundImage: style.backgroundImage,
      backgroundColor: style.backgroundColor,
    };
  }
}

/**
 * Rally (RR-4607): whether `node` is text that draws nothing in a reflowable
 * resource. "The Christmas Pig" (9781338790252) shows each chapter's title as
 * a picture, and the same words in headings under it in `opacity: 0`: the
 * underline was drawn in the blank space under the picture, on words nobody
 * sees, and the reader waited for "Chapter 5". In a fixed layout such text is
 * laid over the words printed in the picture (RR-9323), and read.
 */
export function isInHiddenReflowableText(node) {
  if (window.readium && window.readium.isFixedLayout) {
    return false;
  }
  const element =
    node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  return element ? isHiddenText(element) : false;
}

/**
 * Rally: whether `node` is text read-aloud does not read: clipped away for
 * screen readers only (RR-9948), drawn as ornaments (RR-2905), or drawing
 * nothing in a reflowable resource (RR-4607). Such text is never a page's
 * first word, nor marked.
 */
export function isInUnreadText(node) {
  return (
    isInClippedAwayText(node) ||
    isInOrnamentText(node) ||
    isInHiddenReflowableText(node)
  );
}

export function getFirstVisibleWordText() {
  const range = document.createRange();
  const nodeIterator = document.createNodeIterator(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: function (node) {
        // Only accept text nodes that are not empty, and can be seen and read (RR-9948, RR-2905, RR-4607)
        if (node.nodeValue.trim().length > 0) {
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();

          // Check if any part of the rect is within the viewport (horizontal and vertical).
          // Rally: before `isInUnreadText`, which reads the styles of every element
          // around the node: the scan passes every text node of the pages before.
          if (
            rect.right > 0 &&
            rect.left < window.innerWidth &&
            rect.bottom > 0 &&
            rect.top < window.innerHeight &&
            !isInUnreadText(node)
          ) {
            return NodeFilter.FILTER_ACCEPT;
          }
        }
        return NodeFilter.FILTER_REJECT;
      },
    }
  );

  let documentNode;
  while ((documentNode = nodeIterator.nextNode())) {
    // Loop through each word to find the first visible word within the viewport.
    // Each word is measured where it is (RR-9654), not where it first appears.
    for (const { word, start, end } of wordSpans(documentNode.nodeValue)) {
      if (isZeroWidthOnly(word)) {
        continue; // RR-8475
      }
      const wordRange = document.createRange();
      wordRange.setStart(documentNode, start);
      wordRange.setEnd(documentNode, end);

      const wordRect = wordRange.getBoundingClientRect();

      // Check if the word is within the current viewport
      if (
        wordRect.right > 0 &&
        wordRect.left < window.innerWidth &&
        wordRect.bottom > 0 &&
        wordRect.top < window.innerHeight
      ) {
        // Return the locator for the first visible word
        return { text: getTextFrom(word, wordRange) };
      }
    }
  }

  return null; // Return null if no visible word is found
}

// side: "left" | "right" — restricts to the corresponding half of the viewport.
export function getFirstVisibleWordTextOnSide(side) {
  const halfWidth = window.innerWidth / 2;
  const minX = side === "right" ? halfWidth : 0;
  const maxX = side === "left" ? halfWidth : window.innerWidth;

  const range = document.createRange();
  const nodeIterator = document.createNodeIterator(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: function (node) {
        if (node.nodeValue.trim().length > 0) {
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();
          // Rally: on the page before `isInUnreadText`, as in `getFirstVisibleWordText`.
          if (
            rect.right > minX &&
            rect.left < maxX &&
            rect.bottom > 0 &&
            rect.top < window.innerHeight &&
            !isInUnreadText(node)
          ) {
            return NodeFilter.FILTER_ACCEPT;
          }
        }
        return NodeFilter.FILTER_REJECT;
      },
    }
  );

  let documentNode;
  while ((documentNode = nodeIterator.nextNode())) {
    // Each word is measured where it is (RR-9654), not where it first appears.
    for (const { word, start, end } of wordSpans(documentNode.nodeValue)) {
      if (isZeroWidthOnly(word)) {
        continue; // RR-8475: the blank virtual column's space
      }
      const wordRange = document.createRange();
      wordRange.setStart(documentNode, start);
      wordRange.setEnd(documentNode, end);

      const wordRect = wordRange.getBoundingClientRect();
      const wordCenter = (wordRect.left + wordRect.right) / 2;

      if (
        wordCenter >= minX &&
        wordCenter < maxX &&
        wordRect.bottom > 0 &&
        wordRect.top < window.innerHeight
      ) {
        return { text: getTextFrom(word, wordRange) };
      }
    }
  }

  return null;
}

export function getLastVisibleWordText() {
  const range = document.createRange();
  const nodeIterator = document.createNodeIterator(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: function (node) {
        // Only accept text nodes that are not empty
        if (node.nodeValue.trim().length > 0) {
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();

          // Check if any part of the rect is within the viewport (horizontal and vertical)
          if (
            rect.right > 0 &&
            rect.left < window.innerWidth &&
            rect.bottom > 0 &&
            rect.top < window.innerHeight
          ) {
            return NodeFilter.FILTER_ACCEPT;
          }
        }
        return NodeFilter.FILTER_REJECT;
      },
    }
  );

  // Convert the iterator to an array and reverse it to iterate from the end
  const textNodes = [];
  let documentNode;
  while ((documentNode = nodeIterator.nextNode())) {
    textNodes.push(documentNode);
  }

  for (let i = textNodes.length - 1; i >= 0; i--) {
    const documentNode = textNodes[i];
    // Loop through each word in reverse to find the last visible word within the viewport.
    // Each word is measured where it is (RR-9654), not where it last appears.
    const spans = wordSpans(documentNode.nodeValue);
    for (let j = spans.length - 1; j >= 0; j--) {
      const { word, start, end } = spans[j];
      const wordRange = document.createRange();
      wordRange.setStart(documentNode, start);
      wordRange.setEnd(documentNode, end);

      const wordRect = wordRange.getBoundingClientRect();

      // Check if the word is within the current viewport
      if (
        wordRect.right > 0 &&
        wordRect.left < window.innerWidth &&
        wordRect.bottom > 0 &&
        wordRect.top < window.innerHeight
      ) {
        // Return the locator for the last visible word
        return { text: getTextFrom(word, wordRange) };
      }
    }
  }

  return null; // Return null if no visible word is found
}

// Returns the last word in the whole document (not just the visible viewport).
// The returned object matches the same structure as getLastVisibleWordText():
// { text: LocatorText } where LocatorText comes from getTextFrom().
export function getLastWordText() {
  const root = document.body || document.documentElement || document;
  if (!root) {
    return null;
  }
  const nodeIterator = document.createNodeIterator(root, NodeFilter.SHOW_TEXT, {
    acceptNode: function (node) {
      // Only accept text nodes that are not empty
      if (node.nodeValue.trim().length > 0) {
        return NodeFilter.FILTER_ACCEPT;
      }
      return NodeFilter.FILTER_REJECT;
    },
  });

  // Convert the iterator to an array and reverse it to iterate from the end
  const textNodes = [];
  let documentNode;
  while ((documentNode = nodeIterator.nextNode())) {
    textNodes.push(documentNode);
  }

  for (let i = textNodes.length - 1; i >= 0; i--) {
    const documentNode = textNodes[i];
    const words = documentNode.nodeValue.trim().split(/\s+/);
    if (words.length > 0) {
      // Loop through each word in reverse to find the last visible word within the viewport
      for (let j = words.length - 1; j >= 0; j--) {
        const wordIndex = documentNode.nodeValue.lastIndexOf(words[j]);

        // Create a range for each word
        const wordRange = document.createRange();
        wordRange.setStart(documentNode, wordIndex);
        wordRange.setEnd(documentNode, wordIndex + words[j].length);
        return { text: getTextFrom(words[j], wordRange) };
      }
    }
  }

  return null; // Return null if no word is found
}

function countWords(text) {
  if (!text) {
    return 0;
  }

  const words = text.trim().split(/\s+/).filter(Boolean);
  return words.length;
}

function clampToRange(value, lowerBound, upperBound) {
  return Math.min(Math.max(value, lowerBound), upperBound);
}

export function getReadingProgressForLocator(locator) {
  try {
    const root = document.body || document.documentElement || document;
    if (!root) {
      return null;
    }

    const totalText = root.textContent || "";
    const totalCharacters = totalText.length;
    const totalWords = countWords(totalText);

    const readRange = locator ? rangeFromLocator(locator) : null;
    if (!readRange) {
      return null;
    }

    const fullRange = document.createRange();
    fullRange.selectNodeContents(root);

    const consumedRange = document.createRange();
    consumedRange.setStart(fullRange.startContainer, fullRange.startOffset);
    consumedRange.setEnd(readRange.endContainer, readRange.endOffset);

    const readText = consumedRange.toString();
    const readCharacters = clampToRange(readText.length, 0, totalCharacters);
    const readWords = clampToRange(countWords(readText), 0, totalWords);

    const wordsPercentage = totalWords > 0 ? (readWords / totalWords) * 100 : 0;
    const charactersPercentage =
      totalCharacters > 0 ? (readCharacters / totalCharacters) * 100 : 0;

    return {
      readWords,
      totalWords,
      readCharacters,
      totalCharacters,
      wordsPercentage,
      charactersPercentage,
    };
  } catch (e) {
    logError(e);
    return null;
  }
}

export function hasOCRContainer() {
  // Match on the class alone: the container is a <span> wherever a <div> would be invalid,
  // such as an image inside a <p>.
  return document.querySelector(".ocr-container") !== null;
}

export function getHtmlBodyTextContent() {
  return document.body.textContent;
}

export function getVisibleTextRange() {
  const checkRange = document.createRange();
  let charOffset = 0;
  let rangeStart = -1;
  let rangeEnd = -1;

  const treeWalker = document.createTreeWalker(
    document.body,
    NodeFilter.SHOW_TEXT,
    null
  );

  let node;
  while ((node = treeWalker.nextNode())) {
    const text = node.nodeValue || "";
    const len = text.length;

    if (text.trim().length > 0) {
      checkRange.selectNodeContents(node);
      const rect = checkRange.getBoundingClientRect();

      if (
        rect.right > 0 &&
        rect.left < window.innerWidth &&
        rect.bottom > 0 &&
        rect.top < window.innerHeight
      ) {
        if (rangeStart === -1) {
          rangeStart = charOffset;
        }
        rangeEnd = charOffset + len;
      }
    }

    charOffset += len;
  }

  if (rangeStart === -1) {
    return null;
  }

  return { location: rangeStart, length: rangeEnd - rangeStart };
}

export function getVisibleText() {
  const range = document.createRange();
  const nodeIterator = document.createNodeIterator(
    document.body,
    NodeFilter.SHOW_TEXT,
    {
      acceptNode: function (node) {
        if (node.nodeValue.trim().length > 0) {
          range.selectNodeContents(node);
          const rect = range.getBoundingClientRect();
          if (
            rect.right > 0 &&
            rect.left < window.innerWidth &&
            rect.bottom > 0 &&
            rect.top < window.innerHeight
          ) {
            return NodeFilter.FILTER_ACCEPT;
          }
        }
        return NodeFilter.FILTER_REJECT;
      },
    }
  );

  const parts = [];
  let node;
  while ((node = nodeIterator.nextNode())) {
    const text = node.nodeValue;
    if (text) {
      parts.push(text);
    }
  }

  return parts.join("") || null;
}

/// User Settings.
export function setCSSProperties(properties) {
  for (const name in properties) {
    setProperty(name, properties[name]);
  }
}

// For setting user setting.
export function setProperty(key, value) {
  if (value === null) {
    removeProperty(key);
  } else {
    var root = document.documentElement;
    // The `!important` annotation is added with `setProperty()` because if
    // it's part of the `value`, it will be ignored by the Web View.
    root.style.setProperty(key, value, "important");
  }
}

// For removing user setting.
export function removeProperty(key) {
  var root = document.documentElement;

  root.style.removeProperty(key);
}

/// Toolkit

function debounce(delay, func) {
  var timeout;
  return function () {
    var self = this;
    var args = arguments;
    function callback() {
      func.apply(self, args);
      timeout = null;
    }
    clearTimeout(timeout);
    timeout = setTimeout(callback, delay);
  };
}

export function log() {
  var message = Array.prototype.slice.call(arguments).join(" ");
  webkit.messageHandlers.log.postMessage(message);
}

export function logErrorMessage(msg) {
  logError(new Error(msg));
}

export function logError(e) {
  webkit.messageHandlers.logError.postMessage({
    message: e.message,
  });
}
