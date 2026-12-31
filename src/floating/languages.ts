export interface LanguageOption {
	code: string;
	label: string;
	englishName: string;
}

export const SUPPORTED_LANGUAGES: readonly LanguageOption[] = [
	{ code: "zh-Hans", label: "简体中文", englishName: "Simplified Chinese" },
	{ code: "zh-Hant", label: "繁體中文", englishName: "Traditional Chinese" },
	{ code: "en", label: "English", englishName: "English" },
	{ code: "ja", label: "日本語", englishName: "Japanese" },
	{ code: "ko", label: "한국어", englishName: "Korean" },
	{ code: "fr", label: "Français", englishName: "French" },
	{ code: "de", label: "Deutsch", englishName: "German" },
	{ code: "es", label: "Español", englishName: "Spanish" },
	{ code: "ru", label: "Русский", englishName: "Russian" },
] as const;

const LANGUAGE_MAP = new Map<string, LanguageOption>(
	SUPPORTED_LANGUAGES.map((lang) => [lang.code.toLowerCase(), lang]),
);

function findLanguage(code: string): LanguageOption | undefined {
	return LANGUAGE_MAP.get(code.trim().toLowerCase());
}

export function getLanguageLabel(code: string): string {
	return findLanguage(code)?.label ?? code;
}

export function getLanguageEnglishName(code: string): string {
	return findLanguage(code)?.englishName ?? code;
}

export function resolveTargetLanguage(
	detectedLang: string,
	primaryTarget: string,
	secondaryTarget: string,
): string {
	const detected = detectedLang.trim().toLowerCase();
	const primary = primaryTarget.trim() || "zh-Hans";
	const secondary = secondaryTarget.trim() || (primary.toLowerCase() === "en" ? "zh-Hans" : "en");
	const primaryLower = primary.toLowerCase();

	if (
		detected !== "" &&
		detected !== "unknown" &&
		(detected === primaryLower || (detected === "zh" && primaryLower.startsWith("zh-")))
	) {
		return secondary;
	}

	return primary;
}
