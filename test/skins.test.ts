import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DEFAULT_SETTINGS } from "../src/policy.ts";
import {
	computeHexContrastRatio,
	DEFAULT_EAST_SKIN_ID,
	DEFAULT_WEST_SKIN_ID,
	EAST_SOLAR_TERM_SKINS,
	getSkinsForCategory,
	normalizeSkinCategory,
	normalizeSkinId,
	resolveActiveSkinPreset,
	WEST_HOLIDAY_SKINS,
	type SkinColors,
	type SolarSeason,
} from "../src/skins.ts";

const HEX6_RE = /^#[0-9A-Fa-f]{6}$/;
const HEX6_OR_8_RE = /^#([0-9A-Fa-f]{6}|[0-9A-Fa-f]{8})$/;

describe("skin presets catalog (East 24 Solar Terms & West Holidays)", () => {
	it("contains all 24 Chinese Solar Terms (6 per season) with unique IDs", () => {
		assert.equal(EAST_SOLAR_TERM_SKINS.length, 24);
		const ids = new Set(EAST_SOLAR_TERM_SKINS.map((s) => s.id));
		assert.equal(ids.size, 24);

		const seasons: Exclude<SolarSeason, "all">[] = ["spring", "summer", "autumn", "winter"];
		for (const season of seasons) {
			const group = getSkinsForCategory("east", season);
			assert.equal(group.length, 6, `expected 6 solar terms in ${season}`);
			for (const skin of group) {
				assert.equal(skin.category, "east");
				assert.equal(skin.season, season);
			}
		}
	});

	it("contains 10 Western mainstream holiday presets with unique IDs distinct from East", () => {
		assert.equal(WEST_HOLIDAY_SKINS.length, 10);
		const westIds = new Set(WEST_HOLIDAY_SKINS.map((s) => s.id));
		assert.equal(westIds.size, 10);

		const eastIds = new Set(EAST_SOLAR_TERM_SKINS.map((s) => s.id));
		for (const skin of WEST_HOLIDAY_SKINS) {
			assert.equal(skin.category, "west");
			assert.equal(skin.season, undefined);
			assert.equal(eastIds.has(skin.id), false, `duplicate id across East/West: ${skin.id}`);
		}
	});

	it("strictly separates East and West preset lists (never mixed)", () => {
		const eastList = getSkinsForCategory("east");
		const westList = getSkinsForCategory("west");
		const defaultList = getSkinsForCategory("default");

		assert.equal(eastList.length, 24);
		assert.equal(eastList.every((s) => s.category === "east"), true);
		assert.equal(eastList.some((s) => s.category === "west"), false);

		assert.equal(westList.length, 10);
		assert.equal(westList.every((s) => s.category === "west"), true);
		assert.equal(westList.some((s) => s.category === "east"), false);

		assert.equal(defaultList.length, 0);
	});

	it("uses valid hex colors and meets WCAG readability contrast across all 34 skins", () => {
		const allSkins = [...EAST_SOLAR_TERM_SKINS, ...WEST_HOLIDAY_SKINS];
		const opaqueKeys: (keyof Omit<SkinColors, "isDark" | "highlightTop">)[] = [
			"surface",
			"surfaceTop",
			"surfaceBottom",
			"surfaceAlt",
			"border",
			"textPrimary",
			"textMuted",
			"hoverBg",
			"accentBg",
			"accentHoverBg",
			"accentText",
			"dangerBg",
			"dangerText",
			"divider",
		];

		for (const skin of allSkins) {
			const c = skin.colors;
			assert.equal(typeof c.isDark, "boolean", `${skin.id}.isDark`);
			assert.match(c.highlightTop, HEX6_OR_8_RE, `${skin.id}.highlightTop=${c.highlightTop}`);
			for (const k of opaqueKeys) {
				assert.match(c[k], HEX6_RE, `${skin.id}.${k}=${c[k]}`);
			}

			const primaryOnSurface = computeHexContrastRatio(c.textPrimary, c.surface);
			const primaryOnTop = computeHexContrastRatio(c.textPrimary, c.surfaceTop);
			const primaryOnBottom = computeHexContrastRatio(c.textPrimary, c.surfaceBottom);
			const primaryOnHover = computeHexContrastRatio(c.textPrimary, c.hoverBg);
			const accentContrast = computeHexContrastRatio(c.accentText, c.accentBg);
			const accentHoverContrast = computeHexContrastRatio(c.accentText, c.accentHoverBg);
			const mutedOnSurface = computeHexContrastRatio(c.textMuted, c.surface);

			assert.ok(primaryOnSurface >= 4.5, `${skin.id} textPrimary/surface=${primaryOnSurface.toFixed(2)}`);
			assert.ok(primaryOnTop >= 4.5, `${skin.id} textPrimary/surfaceTop=${primaryOnTop.toFixed(2)}`);
			assert.ok(primaryOnBottom >= 4.5, `${skin.id} textPrimary/surfaceBottom=${primaryOnBottom.toFixed(2)}`);
			assert.ok(primaryOnHover >= 4.5, `${skin.id} textPrimary/hoverBg=${primaryOnHover.toFixed(2)}`);
			assert.ok(accentContrast >= 4.5, `${skin.id} accentText/accentBg=${accentContrast.toFixed(2)}`);
			assert.ok(accentHoverContrast >= 4.5, `${skin.id} accentText/accentHoverBg=${accentHoverContrast.toFixed(2)}`);
			assert.ok(mutedOnSurface >= 3.0, `${skin.id} textMuted/surface=${mutedOnSurface.toFixed(2)}`);
		}
	});
});

describe("skin settings normalization and resolution", () => {
	it("normalizes categories and rejects invalid values", () => {
		assert.equal(normalizeSkinCategory("default"), "default");
		assert.equal(normalizeSkinCategory("east"), "east");
		assert.equal(normalizeSkinCategory("west"), "west");
		assert.equal(normalizeSkinCategory("mixed"), "default");
		assert.equal(normalizeSkinCategory(null), "default");
		assert.equal(normalizeSkinCategory(undefined), "default");
	});

	it("normalizes skin IDs strictly within the requested category", () => {
		assert.equal(normalizeSkinId("east", "dongzhi"), "dongzhi");
		assert.equal(normalizeSkinId("east", "christmas"), DEFAULT_EAST_SKIN_ID);
		assert.equal(normalizeSkinId("east", "unknown"), DEFAULT_EAST_SKIN_ID);

		assert.equal(normalizeSkinId("west", "halloween"), "halloween");
		assert.equal(normalizeSkinId("west", "qingming"), DEFAULT_WEST_SKIN_ID);
		assert.equal(normalizeSkinId("west", 123), DEFAULT_WEST_SKIN_ID);
	});

	it("resolves active preset and matches DEFAULT_SETTINGS", () => {
		assert.equal(DEFAULT_SETTINGS.skinCategory, "default");
		assert.equal(DEFAULT_SETTINGS.eastSkinId, DEFAULT_EAST_SKIN_ID);
		assert.equal(DEFAULT_SETTINGS.westSkinId, DEFAULT_WEST_SKIN_ID);

		assert.equal(resolveActiveSkinPreset("default", "dongzhi", "halloween"), null);
		assert.equal(resolveActiveSkinPreset("east", "dongzhi", "halloween")?.id, "dongzhi");
		assert.equal(resolveActiveSkinPreset("west", "dongzhi", "halloween")?.id, "halloween");
		assert.equal(resolveActiveSkinPreset("east", "halloween", "christmas")?.id, DEFAULT_EAST_SKIN_ID);
		assert.equal(resolveActiveSkinPreset("west", "dongzhi", "dongzhi")?.id, DEFAULT_WEST_SKIN_ID);
	});
});
