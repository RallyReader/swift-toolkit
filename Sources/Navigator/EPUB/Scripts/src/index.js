//
//  Copyright 2025 Readium Foundation. All rights reserved.
//  Use of this source code is governed by the BSD-style license
//  available in the top-level LICENSE file of the project.
//

// Base script used by both reflowable and fixed layout resources.

import "./gestures";
import "./keyboard";
import { findFirstVisibleLocator } from "./dom";
import {
  removeProperty,
  scrollLeft,
  scrollRight,
  scrollToId,
  scrollToPosition,
  scrollToLocator,
  setProperty,
  setCSSProperties,
  rectFromLocator,
  clientRectFromLocator,
  calculateHorizontalPageRanges,
  getColumnCountPerScreen,
  getFirstVisibleWordText,
  getFirstVisibleWordTextOnSide,
  getLastVisibleWordText,
  getLastWordText,
  getReadingProgressForLocator,
  hasOCRContainer,
  getHtmlBodyTextContent,
  getVisibleTextRange,
  getVisibleText,
} from "./utils";
import { getDecorations, registerTemplates } from "./decorator";
import { clearSelection } from "./selection";

// Public API used by the navigator.
global.readium = {
  // utils
  scrollToId: scrollToId,
  scrollToPosition: scrollToPosition,
  scrollToLocator: scrollToLocator,
  scrollLeft: scrollLeft,
  scrollRight: scrollRight,
  setCSSProperties: setCSSProperties,
  setProperty: setProperty,
  removeProperty: removeProperty,
  rectFromLocator: rectFromLocator,
  clientRectFromLocator: clientRectFromLocator,
  calculateHorizontalPageRanges: calculateHorizontalPageRanges,
  getColumnCountPerScreen: getColumnCountPerScreen,
  getFirstVisibleWordText: getFirstVisibleWordText,
  getFirstVisibleWordTextOnSide: getFirstVisibleWordTextOnSide,
  getLastVisibleWordText: getLastVisibleWordText,
  getLastWordText: getLastWordText,
  getReadingProgressForLocator: getReadingProgressForLocator,
  hasOCRContainer: hasOCRContainer,
  getHtmlBodyTextContent: getHtmlBodyTextContent,
  getVisibleTextRange: getVisibleTextRange,
  getVisibleText: getVisibleText,
  // decoration
  registerDecorationTemplates: registerTemplates,
  getDecorations: getDecorations,

  // DOM
  findFirstVisibleLocator: findFirstVisibleLocator,

  // Rally (RR-5038): the selection, also in a fixed-layout page's frame.
  clearSelection: clearSelection,
};
