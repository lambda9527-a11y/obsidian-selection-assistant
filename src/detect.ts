import { getLanguage, type Language } from "./languages.ts";

export interface Detection {
	language?: Language;
	confidence: number;
}

const SCRIPT_LANGUAGES: [RegExp, string][] = [
	[/\p{Script=Hangul}/u, "ko"],
	[/\p{Script=Arabic}/u, "ar"],
	[/\p{Script=Cyrillic}/u, "ru"],
];

const SIMPLIFIED = "们这个来说为时会对国发经过还进样学么后见长东车门问间实现点电话认让应该没";
const TRADITIONAL = "們這個來說為時會對國發經過還進樣學麼後見長東車門問間實現點電話認讓應該沒";
const SIMPLIFIED_RE = new RegExp(`[${SIMPLIFIED}]`, "g");
const TRADITIONAL_RE = new RegExp(`[${TRADITIONAL}]`, "g");

const STOPWORDS: Record<string, string[]> = {
	en: ["the", "and", "is", "are", "of", "to", "in", "that", "it", "with", "for", "this", "was", "you", "not", "be", "have", "on", "can", "how", "what"],
	fr: ["le", "la", "les", "et", "est", "des", "une", "un", "du", "que", "qui", "pour", "dans", "pas", "avec", "sur", "ce", "au"],
	de: ["der", "die", "das", "und", "ist", "nicht", "ein", "eine", "zu", "mit", "sich", "auf", "für", "den", "dem", "von", "ich", "auch"],
	es: ["el", "la", "los", "las", "y", "es", "que", "de", "una", "por", "para", "con", "del", "se", "no", "lo", "como", "más"],
	pt: ["o", "os", "as", "e", "é", "que", "de", "um", "uma", "para", "com", "não", "do", "da", "em", "no", "na", "por"],
	it: ["il", "lo", "gli", "le", "e", "è", "che", "di", "un", "una", "per", "con", "non", "del", "della", "sono", "nel", "anche"],
};

const STOPWORD_SETS: readonly (readonly [string, ReadonlySet<string>])[] = Object.entries(STOPWORDS).map(
	([code, list]) => [code, new Set(list)] as const,
);

const DIACRITIC_HINTS: [RegExp, string][] = [
	[/[äöüß]/i, "de"],
	[/[ñ¿¡]/i, "es"],
	[/[ãõç]/i, "pt"],
	[/[àâéèêëîïôùûüÿœæ]/i, "fr"],
];

function countMatches(text: string, re: RegExp): number {
	return text.match(re)?.length ?? 0;
}

function result(code: string, confidence: number): Detection {
	return { language: getLanguage(code), confidence: Math.min(1, Math.max(0, confidence)) };
}

/**
 * Offline language detector tuned for both single double-clicked words and full paragraphs.
 */
export function detectLanguage(raw: string): Detection {
	const text = raw.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, " ").trim();
	if (!text) return { confidence: 0 };

	const han = countMatches(text, /\p{Script=Han}/gu);
	const kana = countMatches(text, /[\p{Script=Hiragana}\p{Script=Katakana}]/gu);
	const counts = new Map<string, number>();
	if (han + kana > 0) counts.set("cjk", (han + kana) * 0.7);

	const words = text.match(/[\p{L}\p{M}]+/gu) ?? [];
	const latinWords: string[] = [];
	for (const word of words) {
		if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word)) continue;
		if (/\p{Script=Latin}/u.test(word)) {
			latinWords.push(word.toLowerCase());
			counts.set("latin", (counts.get("latin") ?? 0) + 1);
		} else {
			const match = SCRIPT_LANGUAGES.find(([re]) => re.test(word))?.[1] ?? "other";
			counts.set(match, (counts.get(match) ?? 0) + 1);
		}
	}

	const total = [...counts.values()].reduce((a, b) => a + b, 0);
	if (total === 0) return { confidence: 0 };
	const [script, scriptCount] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
	const share = scriptCount / total;

	switch (script) {
		case "cjk": {
			if (kana >= (han + kana) * 0.1) return result("ja", share);
			const simplified = countMatches(text, SIMPLIFIED_RE);
			const traditional = countMatches(text, TRADITIONAL_RE);
			return result(traditional > simplified ? "zh-Hant" : "zh-Hans", share);
		}
		case "latin": {
			const scores = STOPWORD_SETS.map(
				([code, set]) => [code, latinWords.filter((w) => set.has(w)).length] as const,
			);
			scores.sort((a, b) => b[1] - a[1]);
			const [best, hits] = scores[0];
			const lead = hits - scores[1][1];
			if (lead > 0) {
				return result(best, share * Math.min(1, Math.max(0.65, (lead / latinWords.length) * 6)));
			}
			// Short phrases or single double-clicked words without stopwords: check diacritics first, else default ASCII Latin to English.
			for (const [re, code] of DIACRITIC_HINTS) {
				if (re.test(text)) return result(code, share * 0.65);
			}
			if (latinWords.length > 0 && /^[\x20-\x7E\r\n\t]+$/.test(text)) {
				return result("en", share * 0.6);
			}
			return { confidence: 0 };
		}
		case "other":
			return { confidence: 0 };
		default:
			return result(script, share);
	}
}
