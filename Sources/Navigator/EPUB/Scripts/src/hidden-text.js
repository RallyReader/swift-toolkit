//
//  Copyright 2026 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

// Rally (RR-9323): hidden text laid out on the lines of the text the page
// shows. Many fixed-layout picture books print their text in the illustration
// and lay the same text over it, invisible (`p { opacity: 0 }`), for search,
// selection and read-aloud. Each printed line ends with a <br>, and the box
// around the text is sized to the printed text. The book rarely says which
// font that was, so WebKit lays the hidden text out in its default font: a
// little wider, a line wraps one word early, and every line below it moves
// down. Read-aloud marks the hidden words, so its highlight and underline land
// one line below the printed word ("Good Night, Escargot", 9780374396695,
// p.4: the underline for "pajama" under "I hope you").
//
// `decorator.js` stops such text from wrapping where the book breaks its lines
// itself, and narrows a line drawn a little wider than its box to fit it (a
// smaller font, the line height kept). These
// decisions are kept free of DOM access so the cases can be tested in Node
// (test/hidden-text.test.js).

/**
 * A line drawn wider than its box by more than this is not a font that came
 * out wider than the book's: the book means the text to wrap there, so it is
 * left as it is.
 */
export const MAX_FONT_OVERFLOW = 1.25;

/**
 * A line this much wider than its box (px) fits it: a box as wide as its text
 * measures a little differently from the text.
 */
export const FIT_TOLERANCE = 1;

/**
 * Whether text with these computed styles draws nothing: it, or an element
 * around it, is fully transparent, or its glyphs are and nothing else draws
 * them.
 *
 * `opacities` are the computed `opacity` of the text's element and of each
 * element around it; `color` and `textFillColor` are the element's computed
 * `color` and `-webkit-text-fill-color`, `strokeWidth` and `strokeColor` its
 * `-webkit-text-stroke-width` and `-color`, `textShadow` its `text-shadow`
 * (all inherited). `backgrounds` are the `backgroundClip`, `backgroundImage`
 * and `backgroundColor` of the element and of each element around it, read
 * only when the glyphs are transparent (an iterable, so they can be read
 * lazily).
 *
 * Rally (RR-4607): transparent glyphs still draw the text when they are
 * outlined (`-webkit-text-stroke`), cast a shadow, or show a background
 * through them (`background-clip: text`, a title in gradient letters).
 */
export function drawsNoText({
  opacities,
  color,
  textFillColor,
  strokeWidth,
  strokeColor,
  textShadow,
  backgrounds = [],
}) {
  if (opacities.some((opacity) => parseFloat(opacity) === 0)) {
    return true;
  }
  // `-webkit-text-fill-color` defaults to `currentcolor`, which computes to `color`.
  if (!isTransparent(textFillColor || color)) {
    return false;
  }
  if (parseFloat(strokeWidth) > 0 && !isTransparent(strokeColor || color)) {
    return false;
  }
  if (castsAShadow(textShadow, color)) {
    return false;
  }
  for (const background of backgrounds) {
    if (showsThroughText(background)) {
      return false;
    }
  }
  return true;
}

/**
 * Whether a computed `text-shadow` draws a shadow that can be seen: one of its
 * shadows has a color that is not transparent. A shadow with no color takes
 * the text's `color`.
 */
export function castsAShadow(textShadow, color) {
  const value = (textShadow || "").trim().toLowerCase();
  if (value === "" || value === "none") {
    return false;
  }
  // Shadows are separated by commas outside a color's parentheses.
  return value.split(/,(?![^(]*\))/).some((shadow) => {
    const colorFunction = /[a-z-]+\([^)]*\)/.exec(shadow);
    const shadowColor = colorFunction
      ? colorFunction[0]
      : shadow.replace(/-?(?:\d+\.?\d*|\.\d+)(?:[a-z]+|%)?/g, "").trim();
    if (shadowColor === "" || shadowColor === "currentcolor") {
      return !isTransparent(color);
    }
    return !isTransparent(shadowColor);
  });
}

/**
 * Whether an element paints its background inside its text only
 * (`background-clip: text`), and has one: the background draws the letters.
 */
export function showsThroughText({
  backgroundClip,
  backgroundImage,
  backgroundColor,
}) {
  if (!/(^|[\s,])text($|[\s,])/.test((backgroundClip || "").toLowerCase())) {
    return false;
  }
  const image = (backgroundImage || "none").trim();
  if (image !== "" && image !== "none") {
    return true;
  }
  return Boolean(backgroundColor) && !isTransparent(backgroundColor);
}

/** Whether a computed CSS color is fully transparent. */
export function isTransparent(color) {
  if (!color) {
    return false;
  }
  const value = color.trim().toLowerCase();
  if (value === "transparent") {
    return true;
  }
  const match = /^rgba?\(([^)]*)\)$/.exec(value);
  if (!match) {
    return false;
  }
  // "rgba(0, 0, 0, 0)" or "rgb(0 0 0 / 0)".
  const parts = match[1].split(/[\s,/]+/).filter((part) => part.length > 0);
  if (parts.length < 4) {
    return false;
  }
  const alpha = parts[3];
  return parseFloat(alpha) === 0;
}

/**
 * How wide a block's lines are, against the width of its box, as
 * `hiddenLinesLayout` takes them: from the box's start edge to where the
 * lines end (their right in left-to-right text), so text the book sets before
 * the start edge (a negative `text-indent`, 9781338281408 p.37) is not taken
 * for a line too long. A line too long for its box starts at the start edge
 * whatever the alignment, and runs past the end edge.
 *
 * All values are page px: the text's bounds, and the box's content edges.
 */
export function lineExtent({
  textLeft,
  textRight,
  boxLeft,
  boxRight,
  direction,
}) {
  const widest =
    direction === "rtl" ? boxRight - textLeft : textRight - boxLeft;
  return { widest, available: boxRight - boxLeft };
}

/**
 * How to lay out a block of hidden text whose lines the book breaks with <br>,
 * once it is kept from wrapping: `widest` is how far its lines reach from the
 * box's start edge then, `available` the width of its content box (both in
 * page px, see `lineExtent`).
 *
 * Returns `{ nowrap, scale }`: whether to keep it from wrapping, and the
 * scale of its font that fits its widest line in the box (1 when it fits).
 */
export function hiddenLinesLayout({ widest, available }) {
  if (!(widest > 0) || !(available > 0)) {
    return { nowrap: false, scale: 1 };
  }
  if (widest <= available + FIT_TOLERANCE) {
    return { nowrap: true, scale: 1 };
  }
  if (widest > available * MAX_FONT_OVERFLOW) {
    return { nowrap: false, scale: 1 };
  }
  return { nowrap: true, scale: available / widest };
}

// Rally (RR-5221): hidden lines set to fill their box. Some books lay each
// printed line out as a box of its own, positioned on the page and as wide as
// the printed line, justified, with a negative word spacing so that the line
// never comes out wider than its box ("Life Is Better with Friends",
// 9781338812688: `div.just { text-align: justify; word-spacing: -10px }`). A
// box of one line only has a last line, and CSS does not justify a last line:
// the words stay at the box's start, each space 10 px narrower than the
// font's, and each word is marked a little further left of the printed one
// (p.8: the underline for "foodie" under the end of "the" and "food").
// Justifying that line too (`text-align-last: justify`) spreads the words over
// the box: in that book each lands within a few px of the printed word.
//
// The negative word spacing is what tells such a line from a short paragraph:
// a one-line paragraph in a justified box as wide as a column is a last line
// in print too, and is printed as it is set, not across the box.

/**
 * A line this many times narrower than its box is not a line set to fill it:
 * it is left as it is. That book's lines are up to 1.45 times narrower
 * (p.13, "or . . . not.", 5 spaces in a short line).
 */
export const MAX_JUSTIFY_STRETCH = 1.5;

/**
 * Whether a hidden, justified block laid out on `lines` lines, reaching
 * `widest` from its box's start edge in a content box `available` wide (page
 * px, see `lineExtent`), with this computed `wordSpacing` (px), is a line set
 * to fill its box: its line is to be justified too, though it is the last.
 */
export function justifiesItsLastLine({
  lines,
  widest,
  available,
  wordSpacing,
}) {
  if (lines !== 1 || !(widest > 0) || !(available > 0)) {
    return false;
  }
  if (!(wordSpacing < 0)) {
    return false; // Set as a paragraph: its line is a last line in print too.
  }
  if (widest >= available - FIT_TOLERANCE) {
    return false; // It fills its box already.
  }
  return available <= widest * MAX_JUSTIFY_STRETCH;
}

// Rally (RR-9948): text clipped away, for screen readers only. Books hide a
// heading the page shows as a picture ("Sleepless", 9781546126126: each
// chapter opens with `<h1 class="visually-hidden">CHAPTER ONE: MICKEY
// PRIMA</h1>` over the chapter's title image) with the usual screen-reader-only
// rules: `position: absolute; width: 1px; height: 1px; overflow: hidden;
// clip: rect(0, 0, 0, 0); white-space: nowrap`. The text keeps a box on the
// page (1 px at the top of it), so "Start on this page" started on its first
// word, and read-aloud underlined each of its words where WebKit lays them
// out: a line under the title image, then a word past the page's edge that
// turned the page. Such text is not read aloud: it has no place on the page
// (no rect, as a page number has none), and the reader skips it.
//
// Unlike text that draws nothing (`drawsNoText`) and is laid over the words
// printed in a picture, it has nowhere on the page to be marked.

/**
 * Whether an element with these computed styles clips its text away: nothing
 * of it can be seen, wherever it is laid out.
 *
 * `position`, `clip`, `clipPath` and `overflow` are the element's computed
 * values; `width` and `height` its border box (page px).
 */
export function clipsTextAway({
  position,
  clip,
  clipPath,
  overflow,
  width,
  height,
}) {
  // `clip` applies to absolutely positioned elements only.
  if (
    (position === "absolute" || position === "fixed") &&
    clipsToNothing(clip)
  ) {
    return true;
  }
  if (insetsToNothing(clipPath)) {
    return true;
  }
  // The older form: a box of a pixel or less that hides what overflows it.
  const hidesOverflow = /\b(hidden|clip)\b/.test(overflow || "");
  return hidesOverflow && (width <= 1 || height <= 1);
}

/** Whether a computed `clip` ("rect(0px, 0px, 0px, 0px)") leaves no area. */
function clipsToNothing(clip) {
  const match = /^rect\(([^)]*)\)$/.exec((clip || "").trim());
  if (!match) {
    return false; // "auto"
  }
  const values = match[1]
    .split(/[\s,]+/)
    .filter((part) => part.length > 0)
    .map((part) => (part === "auto" ? null : parseFloat(part)));
  if (values.length !== 4) {
    return false;
  }
  const [top, right, bottom, left] = values;
  const noWidth = right !== null && left !== null && right <= left;
  const noHeight = top !== null && bottom !== null && bottom <= top;
  return noWidth || noHeight;
}

/**
 * Whether a computed `clip-path` is an inset that meets itself: "inset(50%)"
 * (the modern screen-reader-only rule) or more, on either axis.
 */
function insetsToNothing(clipPath) {
  const match = /^inset\(([^)]*)\)$/.exec((clipPath || "").trim());
  if (!match) {
    return false;
  }
  // Only percentages say how much of the box is left: "inset(50%)",
  // "inset(50% 0)". A length or a "round" corner leaves it unknown.
  const parts = match[1]
    .split(/\s+round\s+/)[0]
    .trim()
    .split(/\s+/);
  if (!parts.every((part) => /^-?[\d.]+%$/.test(part))) {
    return false;
  }
  const [top, right = top, bottom = top, left = right] = parts.map(parseFloat);
  return top + bottom >= 100 || left + right >= 100;
}

// Rally (RR-2905): letters drawn as ornaments. Books set their dingbats as
// letters in an ornament font: "Stories of the Saints" (9781523503940) opens
// each saint with `<span class="DL-dingbat">u</span> 69–156 <span
// class="DL-dingbat">u</span>` and `<p class="dingbat--h-">h</p>`, in
// `font-family: "HolyOrnaments"`. The page shows a flourish, but the text has
// a "u" and an "h", so read-aloud waited for the child to say them. Like text
// clipped away, such text is not read aloud: it gets no rect, and the reader
// skips it.

/**
 * Whether text in this computed `font-family` is drawn as ornaments, not
 * letters: the family the book asks for first is named as an ornament font.
 * The ones after it only stand in if that font cannot be loaded.
 *
 * "Ornament" counts only as a word ending there ("HolyOrnaments", "Ornament
 * Pro"): a face of "Ornamental" or "Ornamented" capitals draws letters, often a
 * drop cap that is a word's first letter.
 */
export function drawsOrnaments(fontFamily) {
  const first = (fontFamily || "").split(",")[0].replace(/["']/g, "").trim();
  return /ornaments?(?![a-z])|dingbat|wingding|webding|fleuron/i.test(first);
}
