import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import {
  colors,
  contrastRatio,
  lightColors,
  meetsWcagAA,
  midnightViolet,
  radii,
  spacing,
  themes,
  typography,
} from "../src/theme/tokens.ts";

const STATE_VIEWS_PATH = resolve(
  import.meta.dirname,
  "../src/components/ui/StateViews.tsx"
);

test("contrastRatio computes accurate WCAG 2.1 luminance ratios", () => {
  assert.equal(Math.round(contrastRatio("#000000", "#FFFFFF") * 100) / 100, 21);
  assert.equal(Math.round(contrastRatio("#FFFFFF", "#000000") * 100) / 100, 21);
  assert.equal(contrastRatio("#141024", "#141024"), 1);
  assert.ok(contrastRatio("#767676", "#FFFFFF") >= 4.5);
  assert.ok(contrastRatio("#949494", "#FFFFFF") < 4.5);
  assert.equal(Math.round(contrastRatio("#000", "#FFF") * 100) / 100, 21);
});

test("meetsWcagAA enforces 4.5:1 for normal text and 3:1 for large text", () => {
  assert.equal(meetsWcagAA("#000000", "#FFFFFF"), true);
  assert.equal(meetsWcagAA("#949494", "#FFFFFF", false), false);
  // #949494 on #FFFFFF is ~3.03:1 -> passes large text, fails normal text
  assert.equal(meetsWcagAA("#949494", "#FFFFFF", true), true);
  assert.equal(meetsWcagAA("#CCCCCC", "#FFFFFF", true), false);
});

function assertThemeContrastPairs(name, palette) {
  const backgrounds = [
    ["background", palette.background],
    ["surface", palette.surface],
    ["surfaceElevated", palette.surfaceElevated],
  ];

  const foregrounds = [
    ["text", palette.text],
    ["textMuted", palette.textMuted],
    ["accent", palette.accent],
    ["accentLavender", palette.accentLavender],
  ];

  for (const [fgName, fgHex] of foregrounds) {
    for (const [bgName, bgHex] of backgrounds) {
      const ratio = contrastRatio(fgHex, bgHex);
      assert.equal(
        meetsWcagAA(fgHex, bgHex, false),
        true,
        `${name} ${fgName} (${fgHex}) on ${bgName} (${bgHex}) failed WCAG AA: ${ratio.toFixed(2)}:1`
      );
    }
  }

  // Button text on accent backgrounds
  assert.equal(
    meetsWcagAA(palette.textOnAccent, palette.accent, false),
    true,
    `${name} textOnAccent (${palette.textOnAccent}) on accent (${palette.accent}) failed WCAG AA: ${contrastRatio(palette.textOnAccent, palette.accent).toFixed(2)}:1`
  );
  assert.equal(
    meetsWcagAA(palette.textOnAccent, palette.accentLavender, false),
    true,
    `${name} textOnAccent (${palette.textOnAccent}) on accentLavender (${palette.accentLavender}) failed WCAG AA: ${contrastRatio(palette.textOnAccent, palette.accentLavender).toFixed(2)}:1`
  );

  // Semantic state banner pairs
  assert.equal(
    meetsWcagAA(palette.danger, palette.dangerBg, false),
    true,
    `${name} danger (${palette.danger}) on dangerBg (${palette.dangerBg}) failed WCAG AA: ${contrastRatio(palette.danger, palette.dangerBg).toFixed(2)}:1`
  );
  assert.equal(
    meetsWcagAA(palette.warning, palette.warningBg, false),
    true,
    `${name} warning (${palette.warning}) on warningBg (${palette.warningBg}) failed WCAG AA: ${contrastRatio(palette.warning, palette.warningBg).toFixed(2)}:1`
  );
  assert.equal(
    meetsWcagAA(palette.danger, palette.surface, false),
    true,
    `${name} danger (${palette.danger}) on surface (${palette.surface}) failed WCAG AA: ${contrastRatio(palette.danger, palette.surface).toFixed(2)}:1`
  );
  assert.equal(
    meetsWcagAA(palette.warning, palette.surface, false),
    true,
    `${name} warning (${palette.warning}) on surface (${palette.surface}) failed WCAG AA: ${contrastRatio(palette.warning, palette.surface).toFixed(2)}:1`
  );
}

test("midnightViolet (default dark) theme meets WCAG AA contrast for all text/background pairs", () => {
  assert.deepEqual(colors, midnightViolet);
  assert.deepEqual(themes.midnightViolet, midnightViolet);
  assertThemeContrastPairs("midnightViolet", midnightViolet);
});

test("light theme meets WCAG AA contrast for all text/background pairs", () => {
  assert.deepEqual(themes.light, lightColors);
  assertThemeContrastPairs("light", lightColors);
});

test("spacing, radii, and typography tokens are defined", () => {
  assert.ok(spacing.xs > 0 && spacing.sm > spacing.xs && spacing.lg > spacing.md);
  assert.ok(radii.sm > 0 && radii.pill > radii.xl);
  assert.ok(typography.title.fontSize > typography.body.fontSize);
  assert.ok(typography.body.fontSize > typography.caption.fontSize);
});

test("StateViews.tsx exports accessible state components with required a11y attributes", () => {
  const source = readFileSync(STATE_VIEWS_PATH, "utf8");

  for (const name of ["LoadingState", "EmptyState", "ErrorState", "OfflineBanner"]) {
    assert.match(source, new RegExp(`export function ${name}\\b`), `Missing export ${name}`);
  }

  assert.match(source, /theme\/tokens/, "StateViews must consume tokens from theme/tokens");
  assert.match(source, /accessibilityRole=/, "StateViews must define accessibilityRole");
  assert.match(source, /accessibilityLabel=/, "StateViews must define accessibilityLabel");
  assert.match(
    source,
    /accessibilityLiveRegion=["']polite["']/,
    'StateViews must define accessibilityLiveRegion="polite"'
  );
  assert.match(source, /onRetry/, "ErrorState must provide an actionable retry handler");
});
