//
//  Copyright 2026 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

// Rally: the selection in the text of a `::first-letter` drop cap.
//
// Before iOS 27, WebKit's offsets in the text node that holds a drop cap are a
// letter early (RR-6184): a selection made over "name" holds " nam", and the
// caret at a point is a letter early too (`firstLetterShift`). WebKit draws and
// reads such a selection by the same mistake, so the highlight and the
// selection's text are right; only its offsets are off.
//
// RR-9855: a long press in such a text node (iOS 27: any word; before: the drop
// cap itself) makes WebKit select from the page's first drop-cap paragraph to
// the pressed point, across paragraphs. Plain Safari does it too. The caret at
// the press is right, so the pressed word is selected in its place.
//
// RR-1971: when the pressed word is in that first drop-cap paragraph itself, the
// selection stays in the pressed text but still starts near its beginning ("he
// old stories" for "stories", iOS 27), and Start Here went to "The". A new
// selection there that starts inside the paragraph's first word, after the drop
// cap, is replaced the same way. One that starts at a word is WebKit's own: a
// word it keeps whole though the press was on its second part ("1,000", "3.14",
// "U.S."), or a selection dragged back from the press.
//
// RR-2278: in "Camp Cretaceous, Volume Four" (9780593430712) the drop cap is
// "“O" (`“Okay, so…<i>definitely</i> not…`). A press on the "“" selected the
// chapter heading above the paragraph (before iOS 27), one on "Okay" selected
// "kay" or "ay" (a selection starting inside the drop cap leaves it out), and
// one on "definitely", a later text of the paragraph, selected from the drop
// cap to the press ("kay, so…defin"). A word holding the drop cap is now
// selected from the drop cap's start, a selection starting inside the pressed
// word is replaced, and so is one from the drop cap to a later text.

import {
  firstLetterBounds,
  firstLetterElementOf,
  firstLetterShift,
  firstLetterTextBefore,
} from "./rect";

/** A long press older than this made no selection that is changing now. */
const pressLifetime = 3000;

/** Letters, digits and apostrophes: what WebKit's word selection takes. */
const wordCharacter = /[\p{L}\p{N}\p{M}'’]/u;

let press = null;

/**
 * Notes a touch at (`x`, `y`) (viewport coordinates); `hadSelection` when text
 * was selected as it began, so it extends a selection rather than makes one.
 */
export function notePress(x, y, hadSelection, time = Date.now()) {
  press = { x, y, hadSelection, time };
}

/**
 * The range of `selection` in its text: before iOS 27, a selection's offsets in
 * a drop cap's text node are a letter early, so they are moved on by the
 * letter's length (an offset 0 stays: it holds the letter, " My" is "My"). The
 * locator's text around the selection is taken from this range.
 */
export function textRangeOfSelection(range) {
  const start = textOffset(range.startContainer, range.startOffset);
  const end = textOffset(range.endContainer, range.endOffset);
  if (start === range.startOffset && end === range.endOffset) {
    return range;
  }
  const textRange = document.createRange();
  textRange.setStart(range.startContainer, start);
  textRange.setEnd(range.endContainer, end);
  return textRange;
}

function textOffset(node, offset) {
  const shift = offset > 0 ? firstLetterShift(node) : 0;
  return shift > 0 ? Math.min(node.data.length, offset + shift) : offset;
}

/**
 * RR-9855: replaces a selection that a long press in a drop cap's text made
 * across paragraphs with the pressed word. Returns whether it did. A selection
 * within the pressed text node is left as WebKit made it, unless it starts
 * inside the pressed word (RR-2278: "kay" for "Okay") or before it, inside the
 * paragraph's first word (RR-1971, `startsInsideFirstWord`). RR-2278: a press
 * on a later text of a drop-cap paragraph is corrected too
 * (`correctAfterFirstLetterText`).
 */
export function correctLongPressSelection(
  selection = window.getSelection(),
  now = Date.now()
) {
  if (
    !press ||
    press.hadSelection ||
    now - press.time > pressLifetime ||
    !selection ||
    selection.rangeCount !== 1 ||
    selection.isCollapsed ||
    typeof document.caretRangeFromPoint !== "function"
  ) {
    return false;
  }
  const caret = document.caretRangeFromPoint(press.x, press.y);
  const node = caret && caret.startContainer;
  if (!node) {
    return false;
  }
  if (!firstLetterElementOf(node)) {
    return correctAfterFirstLetterText(selection, node, caret.startOffset);
  }
  const word = selectionOfWordAt(node, caret.startOffset);
  if (!word) {
    return false;
  }
  const range = selection.getRangeAt(0);
  if (
    range.startContainer === node &&
    range.endContainer === node &&
    isWebKitsOwnSelection(node, range, word)
  ) {
    return false;
  }
  selection.setBaseAndExtent(node, word.start, node, word.end);
  return true;
}

/**
 * Whether `range`, a selection within the pressed text `node`, is WebKit's own
 * around the pressed `word` (in WebKit's offsets): the word, or more after it
 * (a number, an address), or a selection dragged back from the press. One that
 * starts inside the word (RR-2278: "kay" for "Okay", which leaves the drop cap
 * out) or before it, inside the paragraph's first word (RR-1971), is not.
 */
function isWebKitsOwnSelection(node, range, word) {
  if (range.startOffset === word.start) {
    return true;
  }
  if (range.startOffset > word.start) {
    return false;
  }
  return !startsInsideFirstWord(node.data, textOffset(node, range.startOffset));
}

/**
 * RR-2278: a long press on a later text of a drop-cap paragraph
 * (`“Okay, so…<i>definitely</i>`) makes WebKit select from just after the drop
 * cap to the pressed point ("kay, so…defin"), or from an earlier drop-cap
 * paragraph (RR-9855). Such a selection is replaced with the pressed word, in
 * its own offsets: it is in no drop cap's text. A selection that starts in the
 * pressed text, or at a word of the paragraph's first text, is WebKit's own.
 */
function correctAfterFirstLetterText(selection, node, offset) {
  const dropCapText = firstLetterTextBefore(node);
  if (!dropCapText) {
    return false;
  }
  const start = selection.getRangeAt(0).startContainer;
  if (start === node || !firstLetterElementOf(start)) {
    return false;
  }
  const startOffset = selection.getRangeAt(0).startOffset;
  if (
    start === dropCapText &&
    !startsInsideFirstWord(start.data, textOffset(start, startOffset))
  ) {
    return false;
  }
  const word = wordAt(node.data, offset);
  if (!word) {
    return false;
  }
  selection.setBaseAndExtent(node, word.start, node, word.end);
  return true;
}

/** RR-2278: the class that paints a drop cap as selected. */
const selectedClass = "readium-rally-first-letter-selected";

/**
 * RR-2278: iOS's selection highlight over white is (204, 221, 237), this colour
 * at 20%. It is see-through, as the highlight is, over a dark theme too.
 */
const selectedStyle = `.${selectedClass}::first-letter { background-color: rgba(0, 85, 165, 0.2); }`;

/** At most this many text nodes of a selection are looked at for drop caps. */
const paintedNodesLimit = 500;

let painted = [];

/**
 * RR-2278: WebKit holds a drop cap in a selection ("“Okay" for a press on
 * "Okay") but never paints the highlight over it: only "kay" was highlighted.
 * The drop cap of each paragraph whose first letter `selection` holds gets a
 * background in the highlight's colour, until it no longer does.
 */
export function paintSelectedFirstLetters(selection = window.getSelection()) {
  const elements =
    selection && selection.rangeCount === 1 && !selection.isCollapsed
      ? selectedFirstLetterElements(selection.getRangeAt(0))
      : [];
  for (const element of painted) {
    if (!elements.includes(element)) {
      element.classList.remove(selectedClass);
    }
  }
  if (elements.length > 0) {
    addSelectedStyle();
  }
  for (const element of elements) {
    element.classList.add(selectedClass);
  }
  painted = elements;
}

/** The elements whose `::first-letter` drop cap `range` holds. */
function selectedFirstLetterElements(range) {
  const elements = [];
  const root = range.commonAncestorContainer;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node = root.nodeType === Node.TEXT_NODE ? root : walker.nextNode();
  for (let seen = 0; node && seen < paintedNodesLimit; seen += 1) {
    if (range.intersectsNode(node) && holdsFirstLetterOf(range, node)) {
      elements.push(firstLetterElementOf(node));
    }
    node = node === root ? null : walker.nextNode();
  }
  return elements;
}

/**
 * Whether `range` holds the first letter of the text `node`, a drop cap's, in
 * WebKit's offsets: before iOS 27 the letter has none of its own, a range from
 * 0 holds it and one ending after 0 reaches it.
 */
function holdsFirstLetterOf(range, node) {
  if (!firstLetterElementOf(node)) {
    return false;
  }
  const letter = firstLetterBounds(node.data);
  if (!letter) {
    return false;
  }
  const shifted = firstLetterShift(node) > 0;
  const startsBefore =
    range.startContainer !== node ||
    range.startOffset <= (shifted ? 0 : letter.start);
  const endsAfter =
    range.endContainer !== node ||
    range.endOffset > (shifted ? 0 : letter.start);
  return startsBefore && endsAfter;
}

function addSelectedStyle() {
  if (document.getElementById(selectedClass)) {
    return;
  }
  const style = document.createElement("style");
  style.id = selectedClass;
  style.textContent = selectedStyle;
  document.head.appendChild(style);
}

/**
 * RR-1971: whether a selection starting at `start` (an index in `text`, the
 * text of a drop-cap paragraph's first node) starts where WebKit's long press
 * in the first drop-cap paragraph does: after the drop cap, inside the
 * paragraph's first word ("he old stories"; " had everything" after a drop cap
 * "I"). WebKit's own selections start at a word: a word it keeps whole though
 * its second part was pressed ("1,000", "U.S."), or one dragged back from the
 * press to an earlier word.
 */
export function startsInsideFirstWord(text, start) {
  const letter = text.search(/\S/);
  if (letter === -1 || start <= letter) {
    return false;
  }
  // The first word, after any punctuation before it (“The).
  const firstWordCharacter = text.slice(letter).search(wordCharacter);
  const first =
    firstWordCharacter === -1
      ? null
      : wordAt(text, letter + firstWordCharacter);
  return first !== null && start <= first.end;
}

/**
 * The offsets, as this WebKit takes them, of a selection of the word at
 * `offset` (a caret's, in WebKit's offsets) in the text `node`, or null when
 * there is no word there. A caret on the first letter or the punctuation
 * before it (RR-2278: the "“" of "“Okay") is on the word that letter starts.
 */
export function selectionOfWordAt(node, offset) {
  const shift = firstLetterShift(node);
  const letter = firstLetterBounds(node.data);
  let index = offset > 0 ? offset + shift : 0;
  if (letter && index < letter.end) {
    index = letter.end - 1;
  }
  const word = wordAt(node.data, index);
  if (!word) {
    return null;
  }
  // Back into WebKit's offsets. A word holding the first letter is selected
  // from the letter's start, its punctuation included: from inside the letter
  // the selection leaves it out ("kay", RR-2278). Before iOS 27 the letter has
  // no offsets of its own: a selection from 0 holds it (0 to 1 is "My").
  let start = word.start - shift;
  if (letter && word.start < letter.end) {
    start = shift > 0 ? 0 : letter.start;
  }
  const end = Math.max(start + 1, word.end - shift);
  return { start, end };
}

/** The word of `text` at or just before `offset`, as { start, end }, or null. */
export function wordAt(text, offset) {
  let index = Math.min(offset, text.length - 1);
  if (index < 0) {
    return null;
  }
  if (!wordCharacter.test(text[index])) {
    index -= 1; // a caret just after the word
    if (index < 0 || !wordCharacter.test(text[index])) {
      return null;
    }
  }
  let start = index;
  while (start > 0 && wordCharacter.test(text[start - 1])) {
    start -= 1;
  }
  let end = index + 1;
  while (end < text.length && wordCharacter.test(text[end])) {
    end += 1;
  }
  return { start, end };
}
