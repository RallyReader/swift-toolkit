//
//  Copyright 2026 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

// Rally (RR-9729): a word set on a curve ("ribbit!" in 9781465411020: one SVG <text> per glyph, turned 42° down to
// 11°) is underlined along its letters, one turned piece per letter, and highlighted with one band along them. These
// are the geometry helpers; measuring the letters needs SVG layout, so the real WebKit side is covered by the app's
// ReadiumScriptsTests ("RR-9729 …"). Run with `pnpm test` from Sources/Navigator/EPUB/Scripts.

const {
  extendedEdges,
  hasDescender,
  joinedLine,
  underlinePieces,
} = require("../src/rect");

const edge = (x1, y1, x2, y2) => ({
  start: { x: x1, y: y1 },
  end: { x: x2, y: y2 },
});

describe("joinedLine", () => {
  test("runs from the first edge's start to the last one's end, meeting halfway between letters", () => {
    const points = joinedLine([edge(0, 0, 10, 10), edge(12, 10, 22, 14)]);
    expect(points).toEqual([
      { x: 0, y: 0 },
      { x: 11, y: 10 },
      { x: 22, y: 14 },
    ]);
  });

  test("a single letter is its own edge", () => {
    expect(joinedLine([edge(1, 2, 3, 4)])).toEqual([
      { x: 1, y: 2 },
      { x: 3, y: 4 },
    ]);
  });
});

describe("underlinePieces", () => {
  test("one piece per letter, each ending where the next starts", () => {
    const pieces = underlinePieces([
      edge(0, 0, 10, 10),
      edge(12, 10, 22, 14),
      edge(24, 14, 34, 15),
    ]);
    expect(pieces).toHaveLength(3);
    for (let i = 0; i < pieces.length - 1; i++) {
      expect(pieces[i].end).toEqual(pieces[i + 1].start);
    }
    expect(pieces[0].start).toEqual({ x: 0, y: 0 });
    expect(pieces[2].end).toEqual({ x: 34, y: 15 });
  });
});

describe("extendedEdges", () => {
  test("moves the first start back and the last end on, along each edge", () => {
    const edges = extendedEdges([edge(0, 0, 3, 4), edge(10, 0, 20, 0)], 5);
    expect(edges[0].start.x).toBeCloseTo(-3);
    expect(edges[0].start.y).toBeCloseTo(-4);
    expect(edges[0].end).toEqual({ x: 3, y: 4 });
    expect(edges[1].start).toEqual({ x: 10, y: 0 });
    expect(edges[1].end).toEqual({ x: 25, y: 0 });
  });

  test("leaves the edges it was given unchanged", () => {
    const edges = [edge(0, 0, 10, 0)];
    extendedEdges(edges, 2);
    expect(edges[0]).toEqual(edge(0, 0, 10, 0));
  });

  test("a letter of no width stays where it is", () => {
    const edges = extendedEdges([edge(5, 5, 5, 5)], 2);
    expect(edges[0]).toEqual(edge(5, 5, 5, 5));
  });
});

describe("hasDescender", () => {
  test.each([
    ["up", true],
    ["Roarrrrrr!", false],
    ["ribbit!", false],
    ["jugar", true],
    ["CREEAAK", false],
    ["tumble,", false],
  ])("%s → %s", (word, expected) => {
    expect(hasDescender(word)).toBe(expected);
  });
});
