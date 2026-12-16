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
  castsAShadow,
  drawsNoText,
  drawsOrnaments,
  hiddenLinesLayout,
  isTransparent,
  justifiesItsLastLine,
  showsThroughText,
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

  // RR-4607: transparent glyphs that something else draws.
  describe("transparent glyphs drawn some other way", () => {
    const transparent = "rgba(0, 0, 0, 0)";
    const glyphs = {
      opacities: ["1", "1"],
      color: black,
      textFillColor: transparent,
    };

    test("outlined letters ('-webkit-text-stroke: 2px black')", () => {
      expect(
        drawsNoText({ ...glyphs, strokeWidth: "2px", strokeColor: black })
      ).toBe(false);
    });

    test("an outline in the text's color ('-webkit-text-stroke-width: 1px')", () => {
      expect(drawsNoText({ ...glyphs, strokeWidth: "1px" })).toBe(false);
    });

    test("an outline that draws nothing", () => {
      expect(
        drawsNoText({ ...glyphs, strokeWidth: "0px", strokeColor: black })
      ).toBe(true);
      expect(
        drawsNoText({ ...glyphs, strokeWidth: "2px", strokeColor: transparent })
      ).toBe(true);
      expect(
        drawsNoText({
          ...glyphs,
          color: transparent,
          strokeWidth: "2px",
        })
      ).toBe(true);
    });

    test("letters drawn by their shadow ('color: transparent; text-shadow: 0 0 8px black')", () => {
      expect(
        drawsNoText({
          ...glyphs,
          color: transparent,
          textShadow: "rgb(0, 0, 0) 0px 0px 8px",
        })
      ).toBe(false);
    });

    test("a gradient seen through the letters ('-webkit-background-clip: text')", () => {
      expect(
        drawsNoText({
          ...glyphs,
          backgrounds: [
            { backgroundClip: "border-box", backgroundImage: "none" },
            {
              backgroundClip: "border-box text",
              backgroundImage:
                "linear-gradient(rgb(255, 0, 0), rgb(0, 0, 255))",
              backgroundColor: transparent,
            },
          ],
        })
      ).toBe(false);
    });

    test("a background that stays behind the letters", () => {
      expect(
        drawsNoText({
          ...glyphs,
          backgrounds: [
            {
              backgroundClip: "border-box",
              backgroundImage: "linear-gradient(red, blue)",
              backgroundColor: black,
            },
          ],
        })
      ).toBe(true);
    });

    test("backgrounds are read only for transparent glyphs", () => {
      const read = jest.fn();
      function* backgrounds() {
        read();
        yield { backgroundClip: "text", backgroundColor: black };
      }
      expect(
        drawsNoText({
          opacities: ["1"],
          color: black,
          textFillColor: black,
          backgrounds: backgrounds(),
        })
      ).toBe(false);
      expect(read).not.toHaveBeenCalled();
    });
  });

  test.each([
    ["none", black, false],
    ["", black, false],
    [undefined, black, false],
    ["rgb(0, 0, 0) 0px 0px 8px", "rgba(0, 0, 0, 0)", true],
    ["rgba(0, 0, 0, 0) 1px 1px 0px", black, false],
    [
      "rgba(0, 0, 0, 0) 1px 1px 0px, rgb(255, 0, 0) -1px 0px 2px",
      "rgba(0, 0, 0, 0)",
      true,
    ],
    ["1px 1px 2px", black, true],
    ["1px 1px 2px", "rgba(0, 0, 0, 0)", false],
    ["currentcolor 1px 1px 2px", "rgba(0, 0, 0, 0)", false],
    ["transparent 0 0 4px", black, false],
    ["black 0 0 4px", "rgba(0, 0, 0, 0)", true],
  ])(
    "whether the shadow %p of text colored %p can be seen: %p",
    (textShadow, color, seen) => {
      expect(castsAShadow(textShadow, color)).toBe(seen);
    }
  );

  test.each([
    [{ backgroundClip: "text", backgroundImage: "url(gold.png)" }, true],
    [{ backgroundClip: "text", backgroundColor: "rgb(200, 0, 0)" }, true],
    [
      {
        backgroundClip: "text",
        backgroundImage: "none",
        backgroundColor: "rgba(0, 0, 0, 0)",
      },
      false,
    ],
    [{ backgroundClip: " text", backgroundImage: "none" }, false],
    [
      {
        backgroundClip: "padding-box",
        backgroundImage: "linear-gradient(red, blue)",
      },
      false,
    ],
    [
      { backgroundClip: "border-box, text", backgroundImage: "url(a.png)" },
      true,
    ],
    [{ backgroundClip: "textual", backgroundImage: "url(a.png)" }, false],
    [{}, false],
  ])("whether %p shows through its text: %p", (background, shows) => {
    expect(showsThroughText(background)).toBe(shows);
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
  // 'Life Is Better with Friends': `div.just { word-spacing: -10px }`.
  const line = { lines: 1, wordSpacing: -10 };

  test("a line narrower than its box ('Life Is Better with Friends' p.8: 'Monica is the foodie friend!', 414 px in 474)", () => {
    expect(justifiesItsLastLine({ ...line, widest: 414, available: 474 })).toBe(
      true
    );
  });

  test("up to the limit a line set to fill its box is taken for (p.13: 'or . . . not.', 145 px in 209)", () => {
    expect(justifiesItsLastLine({ ...line, widest: 145, available: 209 })).toBe(
      true
    );
    expect(
      justifiesItsLastLine({
        ...line,
        widest: 100,
        available: 100 * MAX_JUSTIFY_STRETCH,
      })
    ).toBe(true);
  });

  test("a line much narrower than its box is not a line set to fill it", () => {
    expect(
      justifiesItsLastLine({
        ...line,
        widest: 100,
        available: 100 * MAX_JUSTIFY_STRETCH + 1,
      })
    ).toBe(false);
  });

  test("a line that fills its box already is left as it is", () => {
    expect(
      justifiesItsLastLine({ ...line, widest: 488, available: 488.4 })
    ).toBe(false);
    expect(justifiesItsLastLine({ ...line, widest: 500, available: 488 })).toBe(
      false
    );
  });

  test("a block of several lines keeps its last line as CSS sets it: a paragraph's last line is short", () => {
    expect(
      justifiesItsLastLine({ ...line, lines: 2, widest: 414, available: 474 })
    ).toBe(false);
  });

  test.each([
    ["the font's own spacing", 0],
    ["a wider spacing", 2],
    ["not measured", undefined],
    ["not measurable", NaN],
  ])(
    "a one-line paragraph with %s is a last line in print too: left as it is",
    (_, wordSpacing) => {
      expect(
        justifiesItsLastLine({
          lines: 1,
          wordSpacing,
          widest: 414,
          available: 474,
        })
      ).toBe(false);
    }
  );

  test.each([
    ["nothing measured", 0, 474],
    ["no box", 414, 0],
    ["not measurable", NaN, 474],
  ])("%s: left as it is", (_, widest, available) => {
    expect(justifiesItsLastLine({ ...line, widest, available })).toBe(false);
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

  test.each(["Ornament", "Ornaments Pro", "Holy-Ornament", "ORNAMENTS"])(
    "a font named as ornaments: %p",
    (family) => {
      expect(drawsOrnaments(family)).toBe(true);
    }
  );

  test.each([
    '"Ornamental Capitals", serif',
    "Ornamented Initials",
    "OrnamentalBold",
  ])("a font of ornamental letters draws letters: %p", (family) => {
    expect(drawsOrnaments(family)).toBe(false);
  });
});
