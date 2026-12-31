export interface ScreenPoint {
	x: number;
	y: number;
}

export interface ScreenRect {
	x: number;
	y: number;
	width: number;
	height: number;
}

export const CURSOR_OFFSET_X = 12;
export const CURSOR_OFFSET_Y = 14;
export const SCREEN_EDGE_MARGIN = 8;
export const OVERLAP_THRESHOLD_PX = 20;
export const CASCADE_STEP_PX = 24;

export const CARD_POS_MIN_COORD = -32768;
export const CARD_POS_MAX_COORD = 32767;

export const CARD_BASE_WIDTH = 548;
export const CARD_BASE_HEIGHT = 500;
export const CARD_MIN_WIDTH = 340;
export const CARD_MIN_HEIGHT = 310;
export const CARD_MAX_BASE_WIDTH = 3840;
export const CARD_MAX_BASE_HEIGHT = 2400;

export function isValidSavedCardCoordinate(val: unknown): val is number {
	return (
		typeof val === "number" &&
		Number.isFinite(val) &&
		val >= CARD_POS_MIN_COORD &&
		val <= CARD_POS_MAX_COORD
	);
}

export function clampCardBaseDimensions(
	rawWidth?: number,
	rawHeight?: number,
): { width: number; height: number } {
	const w =
		typeof rawWidth === "number" && Number.isFinite(rawWidth) && rawWidth > 0
			? Math.round(rawWidth)
			: CARD_BASE_WIDTH;
	const h =
		typeof rawHeight === "number" && Number.isFinite(rawHeight) && rawHeight > 0
			? Math.round(rawHeight)
			: CARD_BASE_HEIGHT;
	return {
		width: Math.max(CARD_MIN_WIDTH, Math.min(CARD_MAX_BASE_WIDTH, w)),
		height: Math.max(CARD_MIN_HEIGHT, Math.min(CARD_MAX_BASE_HEIGHT, h)),
	};
}

export function computeScaledCardDimensions(
	scalePct: number,
	baseWidth = CARD_BASE_WIDTH,
	baseHeight = CARD_BASE_HEIGHT,
	lockOuterSize = false,
): {
	scalePct: number;
	factor: number;
	width: number;
	height: number;
} {
	const clamped = Math.max(70, Math.min(200, Math.round(scalePct || 100)));
	const factor = clamped / 100;
	const base = clampCardBaseDimensions(baseWidth, baseHeight);
	if (lockOuterSize) {
		return {
			scalePct: clamped,
			factor,
			width: base.width,
			height: base.height,
		};
	}
	return {
		scalePct: clamped,
		factor,
		width: Math.max(CARD_MIN_WIDTH, Math.round(base.width * factor)),
		height: Math.max(CARD_MIN_HEIGHT, Math.round(base.height * factor)),
	};
}

export function clampCardDimensionsToWorkArea(
	size: { width: number; height: number },
	workArea: Pick<ScreenRect, "width" | "height"> | null | undefined,
): { width: number; height: number } {
	if (!workArea || workArea.width <= 0 || workArea.height <= 0) {
		return {
			width: Math.max(CARD_MIN_WIDTH, Math.round(size.width)),
			height: Math.max(CARD_MIN_HEIGHT, Math.round(size.height)),
		};
	}
	return {
		width: Math.min(
			Math.round(size.width),
			Math.max(CARD_MIN_WIDTH, workArea.width - SCREEN_EDGE_MARGIN * 2),
		),
		height: Math.min(
			Math.round(size.height),
			Math.max(CARD_MIN_HEIGHT, workArea.height - SCREEN_EDGE_MARGIN * 2),
		),
	};
}

/**
 * Returns true if `bounds` matches a recent programmatic `setBounds` target within
 * Windows Per-Monitor DPI integer rounding tolerance (`<= 3` DIP), preventing delayed
 * OS resize echo events from overwriting the user's unscaled `baseWidth` / `baseHeight`.
 */
export function isProgrammaticResizeEcho(
	bounds: { width: number; height: number },
	lastProgrammatic: { width: number; height: number } | null,
	toleranceDip = 3,
): boolean {
	if (!lastProgrammatic) return false;
	return (
		Math.abs(bounds.width - lastProgrammatic.width) <= toleranceDip &&
		Math.abs(bounds.height - lastProgrammatic.height) <= toleranceDip
	);
}

/**
 * Returns true if `pos` matches a recent programmatic `setBounds`/`setPosition` target
 * within Windows Per-Monitor DPI integer rounding tolerance (`<= 3` DIP).
 */
export function isProgrammaticMoveEcho(
	pos: ScreenPoint,
	lastProgrammaticPos: ScreenPoint | null,
	toleranceDip = 3,
): boolean {
	if (!lastProgrammaticPos) return false;
	return (
		Math.abs(pos.x - lastProgrammaticPos.x) <= toleranceDip &&
		Math.abs(pos.y - lastProgrammaticPos.y) <= toleranceDip
	);
}

/**
 * Restores a remembered floating card position inside `workArea` (with 0px margin)
 * and cascades by `+24px` (up to 6 attempts) if another open card occupies that spot.
 */
export function computeRememberedCardPosition(opts: {
	savedPosition: ScreenPoint;
	workArea: ScreenRect;
	cardSize: { width: number; height: number };
	existingCardBounds?: readonly ScreenRect[];
}): { position: ScreenPoint; cascaded: boolean } {
	const { savedPosition, workArea, cardSize, existingCardBounds = [] } = opts;

	const minX = workArea.x;
	const minY = workArea.y;
	const maxX = Math.max(minX, workArea.x + workArea.width - cardSize.width);
	const maxY = Math.max(minY, workArea.y + workArea.height - cardSize.height);

	const clamp = (x: number, y: number): ScreenPoint => ({
		x: Math.round(Math.max(minX, Math.min(maxX, x))),
		y: Math.round(Math.max(minY, Math.min(maxY, y))),
	});

	const base = clamp(savedPosition.x, savedPosition.y);
	let candidate = base;
	let cascaded = false;

	for (let attempt = 1; attempt <= 6; attempt++) {
		const collides = existingCardBounds.some(
			(b) =>
				Math.abs(b.x - candidate.x) < OVERLAP_THRESHOLD_PX &&
				Math.abs(b.y - candidate.y) < OVERLAP_THRESHOLD_PX,
		);
		if (!collides) {
			break;
		}
		const shifted = clamp(
			base.x + attempt * CASCADE_STEP_PX,
			base.y + attempt * CASCADE_STEP_PX,
		);
		if (shifted.x === candidate.x && shifted.y === candidate.y) {
			break;
		}
		candidate = shifted;
		cascaded = true;
	}

	return { position: candidate, cascaded };
}

/**
 * Computes a DIP window position anchored right beside the mouse cursor (`+12, +14`),
 * clamped inside the active display's `workArea` (including negative multi-monitor coordinates),
 * and nudged by `+24px` only if another open floating card already occupies that exact spot.
 */
export function computeCursorAnchoredPosition(opts: {
	cursor: ScreenPoint;
	workArea: ScreenRect;
	cardSize: { width: number; height: number };
	existingCardBounds?: readonly ScreenRect[];
}): ScreenPoint {
	const { cursor, workArea, cardSize, existingCardBounds = [] } = opts;

	const minX = workArea.x + SCREEN_EDGE_MARGIN;
	const minY = workArea.y + SCREEN_EDGE_MARGIN;
	const maxX = Math.max(minX, workArea.x + workArea.width - cardSize.width - SCREEN_EDGE_MARGIN);
	const maxY = Math.max(minY, workArea.y + workArea.height - cardSize.height - SCREEN_EDGE_MARGIN);

	const clamp = (x: number, y: number): ScreenPoint => ({
		x: Math.round(Math.max(minX, Math.min(maxX, x))),
		y: Math.round(Math.max(minY, Math.min(maxY, y))),
	});

	let candidate = clamp(cursor.x + CURSOR_OFFSET_X, cursor.y + CURSOR_OFFSET_Y);

	for (let attempt = 1; attempt <= 6; attempt++) {
		const collides = existingCardBounds.some(
			(b) =>
				Math.abs(b.x - candidate.x) < OVERLAP_THRESHOLD_PX &&
				Math.abs(b.y - candidate.y) < OVERLAP_THRESHOLD_PX,
		);
		if (!collides) {
			break;
		}
		const shifted = clamp(
			cursor.x + CURSOR_OFFSET_X + attempt * CASCADE_STEP_PX,
			cursor.y + CURSOR_OFFSET_Y + attempt * CASCADE_STEP_PX,
		);
		if (shifted.x === candidate.x && shifted.y === candidate.y) {
			break;
		}
		candidate = shifted;
	}

	return candidate;
}
