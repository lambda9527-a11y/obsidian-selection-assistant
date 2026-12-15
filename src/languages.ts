import type { Detection } from "./detect.ts";

export interface Language {
	code: string;
	name: string;
	label: string;
}

export const LANGUAGES: Language[] = [
	{ code: "zh-Hans", name: "Simplified Chinese", label: "简体中文" },
	{ code: "en", name: "English", label: "English" },
	{ code: "zh-Hant", name: "Traditional Chinese", label: "繁體中文" },
	{ code: "ja", name: "Japanese", label: "日本語" },
	{ code: "ko", name: "Korean", label: "한국어" },
	{ code: "fr", name: "French", label: "Français" },
	{ code: "de", name: "German", label: "Deutsch" },
	{ code: "es", name: "Spanish", label: "Español" },
	{ code: "pt", name: "Portuguese", label: "Português" },
	{ code: "it", name: "Italian", label: "Italiano" },
	{ code: "ru", name: "Russian", label: "Русский" },
	{ code: "ar", name: "Arabic", label: "العربية" },
];

export const QUICK_CARD_LANGUAGES: Language[] = LANGUAGES.slice(0, 8);

export function getLanguage(code: string): Language | undefined {
	return LANGUAGES.find((l) => l.code === code);
}

function isSameLanguageFamily(a: string, b: string): boolean {
	if (a === b) return true;
	// Treat zh-Hans and zh-Hant as Chinese when auto-flipping between Chinese and English,
	// unless user explicitly configured primary=zh-Hans & secondary=zh-Hant.
	return a.startsWith("zh-") && b.startsWith("zh-");
}

/**
 * Smart bidirectional target language selection:
 * - If detected source matches primary (e.g. Chinese text when primary is zh-Hans), flip to secondary (e.g. English).
 * - Otherwise translate into primary.
 */
export function resolveSmartTargetLanguage(
	detection: Detection,
	primaryCode: string,
	secondaryCode: string,
): Language {
	const primary = getLanguage(primaryCode) ?? LANGUAGES[0];
	const secondary = getLanguage(secondaryCode) ?? LANGUAGES[1];
	const detectedCode = detection.language?.code;

	if (detectedCode && detection.confidence >= 0.45) {
		const exactMatch = detectedCode === primary.code;
		const bothChinesePair = primary.code.startsWith("zh-") && secondary.code.startsWith("zh-");
		const familyMatch = !bothChinesePair && isSameLanguageFamily(detectedCode, primary.code);
		if (exactMatch || familyMatch) {
			return secondary;
		}
	}
	return primary;
}
