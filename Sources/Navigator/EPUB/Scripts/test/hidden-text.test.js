//
//  Copyright 2026 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

// Hidden text laid out on the lines of the text printed under it (RR-9323,
// `layHiddenTextOnItsLines` in decorator.js; RR-5221,
// `justifyHiddenLinesOverTheirBoxes`). The WebKit side, with the book's
// stylesheet and WebKit's default font, is covered by the app's
// ReadiumScriptsTests. Run with `pnpm test` from Sources/Navigator/EPUB/Scripts.

import {
  MAX_FONT_OVERFLOW,
  MAX_JUSTIFY_STRETCH,
  clipsTextAway,
  drawsNoText,
  drawsOrnaments,
  hiddenLinesLayout,
  isTransparent,
  justifiesItsLastLine,
  lineExtent,
} from "../src/hidden-text";

describe("which text draws nothing", () => {
  const black = "rgb(0, 0, 0)";

  test("opacity 0 on the text's element ('Good Night, Escargot': p { opacity: 0 })", () => {
    expect(
      drawsNoText({
        opacities: ["0", "1", "1"],
        color: black,
        textFillColor: black,
      })
    ).toBe(true);
  });

  test("opacity 0 on an element around it", () => {
    expect(
      drawsNoText({
        opacities: ["1", "1", "0"],
        color: black,
        textFillColor: black,
      })
    ).toBe(true);
  });

  test("transparent text ('.hidden-trigger { color: transparent }')", () => {
    const transparent = "rgba(0, 0, 0, 0)";
    expect(
      drawsNoText({
        opacities: ["1"],
        color: transparent,
        textFillColor: transparent,
      })
    ).toBe(true);
  });

  test("transparent glyphs over a coloured text", () => {
    expect(
      drawsNoText({
        opacities: ["1"],
        color: black,
        textFillColor: "rgba(0, 0, 0, 0)",
      })
    ).toBe(true);
  });

  test.each([
    ["shown text", ["1", "1"], black, black],
    ["faded text", ["0.01"], black, black],
    [
      "half-transparent text",
      ["1"],
      "rgba(0, 0, 0, 0.5)",
      "rgba(0, 0, 0, 0.5)",
    ],
    ["no text fill color (older engines)", ["1"], black, undefined],
  ])("%s shows", (_, opacities, color, textFillColor) => {
    expect(drawsNoText({ opacities, color, textFillColor })).toBe(false);
  });

  test.each([
    ["transparent", true],
    ["rgba(0, 0, 0, 0)", true],
    ["rgba(255, 255, 255, 0)", true],
    ["rgb(0 0 0 / 0)", true],
    ["rgba(0, 0, 0, 0.2)", false],
    ["rgb(0, 0, 0)", false],
    ["currentcolor", false],
    ["", false],
  ])("%s is transparent: %s", (color, expected) => {
    expect(isTransparent(color)).toBe(expected);
  });
});

describe("how the hidden lines are laid out, once kept from wrapping", () => {
  test("a line that fits its box stays as it is", () => {
    expect(hiddenLinesLayout({ widest: 400, available: 427 })).toEqual({
      nowrap: true,
      scale: 1,
    });
    expect(hiddenLinesLayout({ widest: 427, available: 427 })).toEqual({
      nowrap: true,
      scale: 1,
    });
  });

  test("a box as wide as its text fits it (9781338281408 p.37: 'Ring!<br/>Ring!', a positioned <p> with no width)", () => {
    expect(hiddenLinesLayout({ widest: 28.6, available: 28.3 })).toEqual({
      nowrap: true,
      scale: 1,
    });
  });

  test("a line a little wider than its box is narrowed to fit (Escargot p.4, WebKit's default serif)", () => {
    // "Now that you’re here, we can have a soirée pyjama!" in a 427 px box.
    const { nowrap, scale } = hiddenLinesLayout({
      widest: 460,
      available: 427,
    });
    expect(nowrap).toBe(true);
    expect(scale).toBeCloseTo(427 / 460, 6);
  });

  test("up to the limit a wider font is taken for", () => {
    const widest = 427 * MAX_FONT_OVERFLOW;
    expect(hiddenLinesLayout({ widest, available: 427 }).nowrap).toBe(true);
  });

  test("a line much wider than its box wraps as the book has it: it is meant to", () => {
    const widest = 427 * MAX_FONT_OVERFLOW + 1;
    expect(hiddenLinesLayout({ widest, available: 427 })).toEqual({
      nowrap: false,
      scale: 1,
    });
  });

  test.each([
    ["nothing measured", 0, 427],
    ["no box", 400, 0],
    ["not measurable", NaN, 427],
  ])("%s: left as it is", (_, widest, available) => {
    expect(hiddenLinesLayout({ widest, available })).toEqual({
      nowrap: false,
      scale: 1,
    });
  });
});

describe("how far the lines reach, against their box", () => {
  test("lines that end inside their box reach its width at most", () => {
    expect(
      lineExtent({
        textLeft: 85,
        textRight: 497,
        boxLeft: 85,
        boxRight: 512,
        direction: "ltr",
      })
    ).toEqual({ widest: 412, available: 427 });
  });

  test("a line that runs past the box's right edge (Escargot p.4)", () => {
    expect(
      lineExtent({
        textLeft: 85,
        textRight: 545,
        boxLeft: 85,
        boxRight: 512,
        direction: "ltr",
      })
    ).toEqual({ widest: 460, available: 427 });
  });

  test("a line set before the start edge is not a line too long (9781338281408 p.37: text-indent -6px)", () => {
    const extent = lineExtent({
      textLeft: 637,
      textRight: 671.5,
      boxLeft: 643,
      boxRight: 671.5,
      direction: "ltr",
    });
    expect(extent).toEqual({ widest: 28.5, available: 28.5 });
    expect(hiddenLinesLayout(extent)).toEqual({ nowrap: true, scale: 1 });
  });

  test("right-to-left lines reach from the right edge", () => {
    expect(
      lineExtent({
        textLeft: 40,
        textRight: 300,
        boxLeft: 50,
        boxRight: 300,
        direction: "rtl",
      })
    ).toEqual({ widest: 260, available: 250 });
  });
});

// RR-5221: a hidden line set to fill its box is justified, though it is the
// last line of its block (`justifyHiddenLinesOverTheirBoxes` in decorator.js).
describe("which hidden lines are justified over their box (RR-5221)", () => {
  test("a line narrower than its box ('Life Is Better with Friends' p.8: 'Monica is the foodie friend!', 414 px in 474)", () => {
    expect(
      justifiesItsLastLine({ lines: 1, widest: 414, available: 474 })
    ).toBe(true);
  });

  test("up to the limit a line set to fill its box is taken for (p.13: 'or . . . not.', 145 px in 209)", () => {
    expect(
      justifiesItsLastLine({ lines: 1, widest: 145, available: 209 })
    ).toBe(true);
    expect(
      justifiesItsLastLine({
        lines: 1,
        widest: 100,
        available: 100 * MAX_JUSTIFY_STRETCH,
      })
    ).toBe(true);
  });

  test("a line much narrower than its box is not a line set to fill it", () => {
    expect(
      justifiesItsLastLine({
        lines: 1,
        widest: 100,
        available: 100 * MAX_JUSTIFY_STRETCH + 1,
      })
    ).toBe(false);
  });

  test("a line that fills its box already is left as it is", () => {
    expect(
      justifiesItsLastLine({ lines: 1, widest: 488, available: 488.4 })
    ).toBe(false);
    expect(
      justifiesItsLastLine({ lines: 1, widest: 500, available: 488 })
    ).toBe(false);
  });

  test("a block of several lines keeps its last line as CSS sets it: a paragraph's last line is short", () => {
    expect(
      justifiesItsLastLine({ lines: 2, widest: 414, available: 474 })
    ).toBe(false);
  });

  test.each([
    ["nothing measured", 0, 474],
    ["no box", 414, 0],
    ["not measurable", NaN, 474],
  ])("%s: left as it is", (_, widest, available) => {
    expect(justifiesItsLastLine({ lines: 1, widest, available })).toBe(false);
  });
});

// RR-9948: text clipped away for screen readers only is not read aloud.
describe("which text is clipped away", () => {
  const shown = {
    position: "static",
    clip: "auto",
    clipPath: "none",
    overflow: "visible",
    width: 300,
    height: 20,
  };

  test("the visually-hidden rules ('Sleepless', 9781546126126: each chapter's <h1>)", () => {
    expect(
      clipsTextAway({
        position: "absolute",
        clip: "rect(0px, 0px, 0px, 0px)",
        clipPath: "none",
        overflow: "hidden",
        width: 1,
        height: 1,
      })
    ).toBe(true);
  });

  test("clip: rect(0 0 0 0) alone, on an absolutely positioned element", () => {
    expect(
      clipsTextAway({
        ...shown,
        position: "absolute",
        clip: "rect(0px 0px 0px 0px)",
      })
    ).toBe(true);
    expect(
      clipsTextAway({
        ...shown,
        position: "fixed",
        clip: "rect(1px, 1px, 1px, 1px)",
      })
    ).toBe(true);
  });

  test("clip is ignored on an element that is not absolutely positioned (as CSS does)", () => {
    expect(clipsTextAway({ ...shown, clip: "rect(0px, 0px, 0px, 0px)" })).toBe(
      false
    );
  });

  test("a clip that leaves an area shows its text", () => {
    expect(
      clipsTextAway({
        ...shown,
        position: "absolute",
        clip: "rect(0px, 200px, 40px, 0px)",
      })
    ).toBe(false);
    expect(
      clipsTextAway({
        ...shown,
        position: "absolute",
        clip: "rect(auto, auto, auto, auto)",
      })
    ).toBe(false);
  });

  test("clip-path: inset(50%), the modern rule, and wider", () => {
    expect(clipsTextAway({ ...shown, clipPath: "inset(50%)" })).toBe(true);
    expect(clipsTextAway({ ...shown, clipPath: "inset(100%)" })).toBe(true);
    expect(clipsTextAway({ ...shown, clipPath: "inset(0% 50%)" })).toBe(true);
  });

  test("a clip-path that leaves an area, or whose area is not known, shows its text", () => {
    expect(clipsTextAway({ ...shown, clipPath: "inset(10%)" })).toBe(false);
    expect(clipsTextAway({ ...shown, clipPath: "inset(10px)" })).toBe(false);
    expect(clipsTextAway({ ...shown, clipPath: "circle(50%)" })).toBe(false);
  });

  test("a box of a pixel that hides what overflows it", () => {
    expect(
      clipsTextAway({ ...shown, overflow: "hidden", width: 1, height: 1 })
    ).toBe(true);
    expect(
      clipsTextAway({ ...shown, overflow: "clip", width: 300, height: 0 })
    ).toBe(true);
  });

  test("a small box whose text overflows it, shown", () => {
    expect(clipsTextAway({ ...shown, width: 1, height: 1 })).toBe(false);
  });

  test("text shown in its box, or drawn transparent over a picture (RR-9323)", () => {
    expect(clipsTextAway(shown)).toBe(false);
    expect(clipsTextAway({ ...shown, overflow: "hidden" })).toBe(false);
  });
});

describe("which text is drawn as ornaments (RR-2905)", () => {
  test("an ornament font ('Stories of the Saints': \"HolyOrnaments\", serif)", () => {
    expect(drawsOrnaments('"HolyOrnaments", serif')).toBe(true);
  });

  test("the usual dingbat fonts", () => {
    expect(drawsOrnaments("Wingdings")).toBe(true);
    expect(drawsOrnaments("'Zapf Dingbats', serif")).toBe(true);
    expect(drawsOrnaments("Webdings")).toBe(true);
    expect(drawsOrnaments("Fleurons Two")).toBe(true);
  });

  test("a text font", () => {
    expect(drawsOrnaments('"Bembo Std", serif')).toBe(false);
    expect(drawsOrnaments("Georgia")).toBe(false);
    expect(drawsOrnaments("")).toBe(false);
    expect(drawsOrnaments(undefined)).toBe(false);
  });

  test("only the font asked for first: the others stand in when it cannot be loaded", () => {
    expect(drawsOrnaments('"Bembo Std", "Zapf Dingbats", serif')).toBe(false);
  });
});
