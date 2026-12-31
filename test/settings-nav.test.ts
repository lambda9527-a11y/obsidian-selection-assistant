import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
	DEFAULT_SETTINGS_TAB,
	getNextSettingsTabId,
	getSettingsTabMeta,
	isSettingsTabId,
	normalizeSettingsTabId,
	SETTINGS_TABS,
	type SettingsTabId,
} from "../src/settings-tabs-meta.ts";

const EXPECTED_TAB_IDS: ReadonlyArray<SettingsTabId> = [
	"general",
	"appearance",
	"floating",
	"translation",
	"prompts",
	"tts",
	"screenshot",
	"diagnostics",
];

describe("SETTINGS_TABS metadata catalog", () => {
	it("contains the expected 8 unique tabs including DEFAULT_SETTINGS_TAB", () => {
		assert.ok(SETTINGS_TABS.length > 0);
		assert.equal(SETTINGS_TABS.length, 8);
		assert.equal(DEFAULT_SETTINGS_TAB, "general");

		const ids = SETTINGS_TABS.map((tab) => tab.id);
		assert.deepEqual(ids, EXPECTED_TAB_IDS);
		assert.equal(new Set(ids).size, SETTINGS_TABS.length);
		assert.ok(ids.includes(DEFAULT_SETTINGS_TAB));
	});

	it("provides non-empty, trimmed labels and descriptions for every tab", () => {
		for (const tab of SETTINGS_TABS) {
			assert.ok(tab.label.trim().length > 0, `${tab.id} label must be non-empty`);
			assert.equal(tab.label, tab.label.trim(), `${tab.id} label must be trimmed`);
			assert.ok(tab.description.trim().length > 0, `${tab.id} description must be non-empty`);
			assert.equal(tab.description, tab.description.trim(), `${tab.id} description must be trimmed`);
		}
	});
});

describe("isSettingsTabId and normalizeSettingsTabId", () => {
	it("accepts all valid tab IDs", () => {
		for (const id of EXPECTED_TAB_IDS) {
			assert.equal(isSettingsTabId(id), true);
			assert.equal(normalizeSettingsTabId(id), id);
			assert.equal(normalizeSettingsTabId(id, "diagnostics"), id);
		}
	});

	it("rejects invalid values and falls back to DEFAULT_SETTINGS_TAB or explicit fallback", () => {
		const invalidValues: unknown[] = [
			"unknown",
			"general ",
			" general",
			"",
			"General",
			"TTS",
			"Diagnostics",
			null,
			undefined,
			0,
			42,
			NaN,
			{},
			[],
			{ id: "general" },
		];

		for (const value of invalidValues) {
			assert.equal(isSettingsTabId(value), false, `expected invalid: ${String(value)}`);
			assert.equal(normalizeSettingsTabId(value), DEFAULT_SETTINGS_TAB);
			assert.equal(normalizeSettingsTabId(value, "tts"), "tts");
		}
	});
});

describe("getSettingsTabMeta", () => {
	it("returns exact metadata for every valid tab ID", () => {
		for (const expected of SETTINGS_TABS) {
			const actual = getSettingsTabMeta(expected.id);
			assert.deepEqual(actual, expected);
		}
	});

	it("falls back safely to the first tab when given an invalid cast value", () => {
		const fallback = getSettingsTabMeta("nonexistent" as SettingsTabId);
		assert.deepEqual(fallback, SETTINGS_TABS[0]);
	});
});

describe("getNextSettingsTabId keyboard navigation", () => {
	it("advances forward with ArrowRight and wraps from last tab to first", () => {
		for (let i = 0; i < SETTINGS_TABS.length; i++) {
			const current = SETTINGS_TABS[i].id;
			const expected = SETTINGS_TABS[(i + 1) % SETTINGS_TABS.length].id;
			assert.equal(getNextSettingsTabId(current, "ArrowRight"), expected);
		}
	});

	it("moves backward with ArrowLeft and wraps from first tab to last", () => {
		for (let i = 0; i < SETTINGS_TABS.length; i++) {
			const current = SETTINGS_TABS[i].id;
			const expected = SETTINGS_TABS[(i - 1 + SETTINGS_TABS.length) % SETTINGS_TABS.length].id;
			assert.equal(getNextSettingsTabId(current, "ArrowLeft"), expected);
		}
	});

	it("jumps to the first tab on Home and the last tab on End from any tab", () => {
		const firstId = SETTINGS_TABS[0].id;
		const lastId = SETTINGS_TABS[SETTINGS_TABS.length - 1].id;

		for (const tab of SETTINGS_TABS) {
			assert.equal(getNextSettingsTabId(tab.id, "Home"), firstId);
			assert.equal(getNextSettingsTabId(tab.id, "End"), lastId);
		}
	});

	it("returns null for unrelated keys", () => {
		const unrelatedKeys = ["Enter", "Space", " ", "Tab", "ArrowDown", "ArrowUp", "Escape", ""];
		for (const tab of SETTINGS_TABS) {
			for (const key of unrelatedKeys) {
				assert.equal(getNextSettingsTabId(tab.id, key), null, `expected null for ${tab.id} + ${JSON.stringify(key)}`);
			}
		}
	});

	it("handles an invalid cast current tab ID by treating index as 0", () => {
		const invalid = "invalid" as SettingsTabId;
		assert.equal(getNextSettingsTabId(invalid, "ArrowRight"), SETTINGS_TABS[1].id);
		assert.equal(getNextSettingsTabId(invalid, "ArrowLeft"), SETTINGS_TABS[SETTINGS_TABS.length - 1].id);
		assert.equal(getNextSettingsTabId(invalid, "Home"), SETTINGS_TABS[0].id);
		assert.equal(getNextSettingsTabId(invalid, "End"), SETTINGS_TABS[SETTINGS_TABS.length - 1].id);
		assert.equal(getNextSettingsTabId(invalid, "Enter"), null);
	});
});
