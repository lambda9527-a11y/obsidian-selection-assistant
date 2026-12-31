export const TEXT_ZOOM_MIN_PCT = 80;
export const TEXT_ZOOM_MAX_PCT = 200;
export const TEXT_ZOOM_DEFAULT_PCT = 100;
export const TEXT_ZOOM_STEP_PCT = 10;
export const TRANSLATED_TEXT_BASE_FONT_PX = 13.8;

export function clampTranslatedTextScalePct(rawPct?: number): number {
	if (typeof rawPct !== "number" || !Number.isFinite(rawPct) || rawPct <= 0) {
		return TEXT_ZOOM_DEFAULT_PCT;
	}
	return Math.max(TEXT_ZOOM_MIN_PCT, Math.min(TEXT_ZOOM_MAX_PCT, Math.round(rawPct)));
}

export function stepTranslatedTextScalePct(currentPct: number, deltaPct: number): number {
	const base = clampTranslatedTextScalePct(currentPct);
	if (!Number.isFinite(deltaPct)) {
		return base;
	}
	return clampTranslatedTextScalePct(base + Math.round(deltaPct));
}

export function computeTranslatedTextFontPx(
	scalePct: number,
	basePx = TRANSLATED_TEXT_BASE_FONT_PX,
): number {
	const clamped = clampTranslatedTextScalePct(scalePct);
	return Number(((basePx * clamped) / 100).toFixed(2));
}
