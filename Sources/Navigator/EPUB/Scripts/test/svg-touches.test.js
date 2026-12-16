//
//  Copyright 2026 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

// Rally (RR-2903): touches go through an <svg>'s box to the text under it
// (`svgTouchesRules` in gestures.js). jsdom has no hit testing and ignores
// `pointer-events` attributes, so these tests check which elements each rule
// selects; the app's ReadiumScriptsTests check where touches land in WebKit.

import { svgTouchesRules } from "../src/gestures";

const svg = "http://www.w3.org/2000/svg";

function selected(value) {
  const { selector } = svgTouchesRules.find((rule) => rule.value === value);
  return Array.from(document.querySelectorAll(selector)).map(
    (element) => element.id
  );
}

describe("which svg elements the touch rules change (RR-2903)", () => {
  beforeEach(() => {
    document.body.innerHTML =
      "<p>Call me Ishmael.</p>" +
      `<svg xmlns="${svg}" id="page">` +
      '<image id="art" />' +
      '<rect id="hotspot" fill="none" pointer-events="all" />' +
      '<g id="group" pointer-events="all"><rect id="inGroup" /></g>' +
      '<g id="plainGroup"><rect id="inPlainGroup" /></g>' +
      '<text id="title"><tspan id="word">Pequod</tspan></text>' +
      '<svg id="inner"><rect id="innerRect" /></svg>' +
      "</svg>" +
      `<svg xmlns="${svg}" id="own" pointer-events="visible">` +
      '<rect id="ownRect" />' +
      "</svg>";
  });

  test("only an outermost svg that sets no pointer-events of its own lets touches through", () => {
    expect(selected("none")).toEqual(["page"]);
  });

  test("its children the book leaves to the default get the default back; deeper elements inherit", () => {
    expect(selected("visiblePainted")).toEqual([
      "art",
      "plainGroup",
      "title",
      "inner",
    ]);
  });

  test("its text takes touches wherever it is laid out", () => {
    expect(selected("visible")).toEqual(["title"]);
  });

  test("the rules weigh nothing, so any rule of the book's wins", () => {
    svgTouchesRules.forEach(({ selector }) => {
      expect(selector).toMatch(/^:where\(.*\)$/);
    });
  });
});
