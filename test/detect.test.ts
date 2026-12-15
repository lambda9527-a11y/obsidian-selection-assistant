import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { detectLanguage } from "../src/detect.ts";
import { getLanguage, resolveSmartTargetLanguage } from "../src/languages.ts";

describe("detectLanguage", () => {
	it("returns zero confidence for empty, whitespace, punctuation, and URL-only inputs", () => {
		for (const input of ["", "   \n\t  ", "12345 !@# $%", "https://example.com/docs?q=1#top", "  http://127.0.0.1:8318/v1  "]) {
			const res = detectLanguage(input);
			assert.equal(res.language, undefined, `expected undefined language for ${JSON.stringify(input)}`);
			assert.equal(res.confidence, 0);
		}
	});

	it("detects single double-clicked ASCII English words", () => {
		for (const word of ["algorithm", "ephemeral", "serendipity"]) {
			const res = detectLanguage(word);
			assert.equal(res.language?.code, "en", `expected en for ${word}`);
			assert.ok(res.confidence >= 0.45, `expected confidence >= 0.45 for ${word}, got ${res.confidence}`);
		}
	});

	it("detects English sentences and ignores embedded URLs", () => {
		const res = detectLanguage("The quick brown fox jumps over the lazy dog and it is fast.");
		assert.equal(res.language?.code, "en");
		assert.ok(res.confidence >= 0.65);

		const withUrl = detectLanguage("Check https://example.com/some/very/long/path for the details");
		assert.equal(withUrl.language?.code, "en");
		assert.ok(withUrl.confidence >= 0.65);
	});

	it("detects Simplified Chinese", () => {
		const sentence = detectLanguage("今天天气真好，我们去公园散步吧。");
		assert.equal(sentence.language?.code, "zh-Hans");
		assert.equal(sentence.confidence, 1);

		const neutralHan = detectLanguage("你好世界");
		assert.equal(neutralHan.language?.code, "zh-Hans");
		assert.equal(neutralHan.confidence, 1);
	});

	it("detects Traditional Chinese", () => {
		const res = detectLanguage("這是一個繁體中文的測試句子，我們應該支持這個功能。");
		assert.equal(res.language?.code, "zh-Hant");
		assert.equal(res.confidence, 1);
	});

	it("detects Japanese with kana and mixed kanji/kana", () => {
		const mixed = detectLanguage("今日はいい天気ですね。");
		assert.equal(mixed.language?.code, "ja");
		assert.equal(mixed.confidence, 1);

		const katakana = detectLanguage("アルゴリズム");
		assert.equal(katakana.language?.code, "ja");
		assert.equal(katakana.confidence, 1);
	});

	it("detects Korean", () => {
		const res = detectLanguage("안녕하세요 오늘 날씨가 정말 좋네요");
		assert.equal(res.language?.code, "ko");
		assert.equal(res.confidence, 1);
	});

	it("detects German, French, and Spanish via diacritics and stopwords", () => {
		const deWord = detectLanguage("Straße");
		assert.equal(deWord.language?.code, "de");
		assert.ok(deWord.confidence >= 0.45);

		const deSentence = detectLanguage("Das ist ein guter Tag für uns und nicht schlecht.");
		assert.equal(deSentence.language?.code, "de");

		const frWord = detectLanguage("élégant");
		assert.equal(frWord.language?.code, "fr");
		assert.ok(frWord.confidence >= 0.45);

		const frSentence = detectLanguage("Le chat est dans la maison avec un chien.");
		assert.equal(frSentence.language?.code, "fr");

		const esWord = detectLanguage("mañana");
		assert.equal(esWord.language?.code, "es");
		assert.ok(esWord.confidence >= 0.45);

		const esSentence = detectLanguage("El perro es grande y la casa está con árboles.");
		assert.equal(esSentence.language?.code, "es");
	});
});

describe("resolveSmartTargetLanguage", () => {
	it("flips Simplified Chinese to English when primary=zh-Hans and secondary=en", () => {
		const detection = detectLanguage("这是一段简体中文测试文本。");
		const target = resolveSmartTargetLanguage(detection, "zh-Hans", "en");
		assert.equal(target.code, "en");
	});

	it("treats Traditional Chinese as same Chinese family when primary=zh-Hans and secondary=en", () => {
		const detection = detectLanguage("這是一段繁體中文測試文本。");
		const target = resolveSmartTargetLanguage(detection, "zh-Hans", "en");
		assert.equal(target.code, "en");
	});

	it("translates English and third languages into primary zh-Hans", () => {
		assert.equal(resolveSmartTargetLanguage(detectLanguage("ephemeral"), "zh-Hans", "en").code, "zh-Hans");
		assert.equal(resolveSmartTargetLanguage(detectLanguage("今日はいい天気です"), "zh-Hans", "en").code, "zh-Hans");
	});

	it("handles explicit zh-Hans <-> zh-Hant pair without conflating variants", () => {
		const hans = detectLanguage("我们应该支持这个功能");
		const hant = detectLanguage("我們應該支持這個功能");
		assert.equal(resolveSmartTargetLanguage(hans, "zh-Hans", "zh-Hant").code, "zh-Hant");
		assert.equal(resolveSmartTargetLanguage(hant, "zh-Hans", "zh-Hant").code, "zh-Hans");
	});

	it("falls back to primary when confidence is below 0.45 or language is unknown", () => {
		const lowConf = { language: getLanguage("zh-Hans"), confidence: 0.44 };
		assert.equal(resolveSmartTargetLanguage(lowConf, "zh-Hans", "en").code, "zh-Hans");

		const thresholdConf = { language: getLanguage("zh-Hans"), confidence: 0.45 };
		assert.equal(resolveSmartTargetLanguage(thresholdConf, "zh-Hans", "en").code, "en");

		const empty = detectLanguage("");
		assert.equal(resolveSmartTargetLanguage(empty, "zh-Hans", "en").code, "zh-Hans");
	});
});
