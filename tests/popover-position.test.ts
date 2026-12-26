import test from "node:test";
import assert from "node:assert/strict";
import { computePopoverPosition } from "../src/popoverPosition.ts";

function resolvedRect(
  geom: ReturnType<typeof computePopoverPosition>,
  viewportHeight: number,
  desiredHeight: number,
) {
  const renderedHeight = Math.min(desiredHeight, geom.maxHeight);
  const top =
    geom.top !== undefined
      ? geom.top
      : viewportHeight - (geom.bottom ?? 0) - renderedHeight;
  const bottom = top + renderedHeight;
  const left = geom.left;
  const right = left + geom.width;
  return { top, bottom, left, right, height: renderedHeight };
}

test("computePopoverPosition flips downward on centered welcome screen when spaceAbove is tighter than spaceBelow", () => {
  const geom = computePopoverPosition({
    triggerRect: { top: 250, bottom: 280, left: 320, right: 440, width: 120 },
    viewportWidth: 1280,
    viewportHeight: 640,
    desiredHeight: 360,
  });
  assert.equal(geom.placement, "bottom");
  assert.equal(geom.top, 288);
  const rect = resolvedRect(geom, 640, 360);
  assert.ok(rect.top >= 8);
  assert.ok(rect.bottom <= 640 - 8);
  assert.ok(rect.left >= 8);
  assert.ok(rect.right <= 1280 - 8);
});

test("computePopoverPosition opens upward when docked near bottom of canvas", () => {
  const geom = computePopoverPosition({
    triggerRect: { top: 860, bottom: 890, left: 360, right: 490, width: 130 },
    viewportWidth: 1440,
    viewportHeight: 920,
    desiredHeight: 380,
  });
  assert.equal(geom.placement, "top");
  assert.equal(geom.bottom, 68);
  const rect = resolvedRect(geom, 920, 380);
  assert.ok(rect.top >= 8);
  assert.ok(rect.bottom <= 920 - 8);
  assert.ok(rect.bottom <= 860 - 8);
});

test("computePopoverPosition clamps horizontally on 390px mobile and near right edge of split pane", () => {
  const mobile = computePopoverPosition({
    triggerRect: { top: 240, bottom: 270, left: 160, right: 320, width: 160 },
    viewportWidth: 390,
    viewportHeight: 844,
    desiredHeight: 380,
  });
  assert.equal(mobile.placement, "bottom");
  const mRect = resolvedRect(mobile, 844, 380);
  assert.ok(mRect.left >= 8);
  assert.ok(mRect.right <= 390 - 8);
  assert.ok(mRect.top >= 8);
  assert.ok(mRect.bottom <= 844 - 8);

  const rightPane = computePopoverPosition({
    triggerRect: { top: 580, bottom: 610, left: 1120, right: 1240, width: 120 },
    viewportWidth: 1280,
    viewportHeight: 640,
    desiredHeight: 360,
  });
  assert.equal(rightPane.placement, "top");
  const rRect = resolvedRect(rightPane, 640, 360);
  assert.ok(rRect.left >= 8);
  assert.ok(rRect.right <= 1280 - 8);
  assert.ok(rRect.top >= 8);
  assert.ok(rRect.bottom <= 640 - 8);
});

test("computePopoverPosition keeps all 4 edges strictly inside ultra-short viewports", () => {
  for (const [vh, triggerTop] of [
    [320, 145],
    [360, 110],
    [360, 290],
  ] as const) {
    const geom = computePopoverPosition({
      triggerRect: {
        top: triggerTop,
        bottom: triggerTop + 30,
        left: 20,
        right: 160,
        width: 140,
      },
      viewportWidth: 390,
      viewportHeight: vh,
      desiredHeight: 420,
    });
    const rect = resolvedRect(geom, vh, 420);
    assert.ok(rect.top >= 8, `top=${rect.top} violated >= 8 for vh=${vh}`);
    assert.ok(
      rect.bottom <= vh - 8,
      `bottom=${rect.bottom} violated <= ${vh - 8} for vh=${vh}`,
    );
    assert.ok(rect.left >= 8);
    assert.ok(rect.right <= 390 - 8);
  }
});
