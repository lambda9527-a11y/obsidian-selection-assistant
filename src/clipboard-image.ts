import { computeImageScaleDimensions } from "./in-app-overlay-utils.ts";

export type ClipboardImageResult =
	| {
			ok: true;
			mimeType: "image/png" | "image/jpeg";
			base64: string;
			width: number;
			height: number;
	  }
	| {
			ok: false;
			reason: string;
	  };

interface ElectronNativeImageLike {
	isEmpty: () => boolean;
	toPNG: () => Uint8Array;
}

interface ElectronClipboardLike {
	readImage: () => ElectronNativeImageLike;
}

interface ElectronModuleLike {
	clipboard?: ElectronClipboardLike;
}

type DynamicRequireFn = (id: string) => unknown;

interface WindowWithClipboardApis extends Window {
	require?: DynamicRequireFn;
	Image?: typeof Image;
	URL?: typeof URL;
}

interface DecodedImageSource {
	source: CanvasImageSource;
	width: number;
	height: number;
	dispose: () => void;
}

const SUPPORTED_CLIPBOARD_IMAGE_MIMES = [
	"image/png",
	"image/jpeg",
	"image/webp",
	"image/bmp",
	"image/gif",
] as const;

const PRIMARY_MAX_EDGE = 1568;
const FALLBACK_MAX_EDGE = 1280;
const PNG_MAX_BYTES = 250 * 1024;
const JPEG_Q85_MAX_BYTES = 600 * 1024;
const JPEG_Q75_MAX_BYTES = 650 * 1024;

const NO_IMAGE_PIXEL_DATA_REASON =
	"剪贴板中未检测到图片像素数据（请先复制图片或截屏到剪贴板，不支持仅复制文件路径）。";

function extractBase64FromDataUrl(dataUrl: string, expectedPrefix: string): string | null {
	if (!dataUrl.startsWith(expectedPrefix)) return null;
	const base64 = dataUrl.slice(expectedPrefix.length);
	return base64.length > 0 ? base64 : null;
}

function estimateBase64ByteLength(base64: string): number {
	const len = base64.length;
	if (len === 0) return 0;
	let padding = 0;
	if (base64.endsWith("==")) {
		padding = 2;
	} else if (base64.endsWith("=")) {
		padding = 1;
	}
	return Math.max(0, Math.floor((len * 3) / 4) - padding);
}

async function readImageBlobFromWebClipboard(win: Window): Promise<Blob | null> {
	const clipboard = win.navigator?.clipboard;
	if (!clipboard || typeof clipboard.read !== "function") return null;

	try {
		const items = await clipboard.read();
		if (!Array.isArray(items)) return null;
		for (const item of items) {
			if (!item || !Array.isArray(item.types)) continue;
			for (const mime of SUPPORTED_CLIPBOARD_IMAGE_MIMES) {
				if (item.types.includes(mime)) {
					const blob = await item.getType(mime);
					if (blob && blob.size > 0) {
						return blob;
					}
				}
			}
		}
	} catch {
		// Web Clipboard API often rejects without permission/focus on Electron desktop; fall back to Electron.
	}
	return null;
}

function loadElectronClipboard(win: Window): ElectronClipboardLike | null {
	const candidates: (DynamicRequireFn | undefined)[] = [
		(win as WindowWithClipboardApis).require,
		typeof window !== "undefined" && window !== win ? (window as WindowWithClipboardApis).require : undefined,
		typeof require === "function" ? (require as DynamicRequireFn) : undefined,
	];

	for (const req of candidates) {
		if (typeof req !== "function") continue;
		try {
			const mod = req("electron") as ElectronModuleLike | null | undefined;
			if (mod?.clipboard && typeof mod.clipboard.readImage === "function") {
				return mod.clipboard;
			}
		} catch {
			// Ignore unavailable Electron module in browser or unit-test environments.
		}
	}
	return null;
}

function readImageBlobFromElectron(win: Window): Blob | null {
	const electronClipboard = loadElectronClipboard(win);
	if (!electronClipboard) return null;

	try {
		const nativeImg = electronClipboard.readImage();
		if (!nativeImg || typeof nativeImg.isEmpty !== "function" || nativeImg.isEmpty()) {
			return null;
		}
		if (typeof nativeImg.toPNG !== "function") return null;
		const pngBytes = nativeImg.toPNG();
		if (!pngBytes || pngBytes.byteLength === 0) return null;
		const copy = new Uint8Array(pngBytes.byteLength);
		copy.set(pngBytes);
		return new Blob([copy], { type: "image/png" });
	} catch {
		return null;
	}
}

async function decodeImageBlob(win: Window, blob: Blob): Promise<DecodedImageSource> {
	const winApis = win as WindowWithClipboardApis;
	const urlApi = winApis.URL ?? (typeof URL !== "undefined" ? URL : undefined);
	const ImageCtor = winApis.Image ?? (typeof Image !== "undefined" ? Image : undefined);

	if (urlApi && typeof urlApi.createObjectURL === "function" && typeof ImageCtor === "function") {
		const objectUrl = urlApi.createObjectURL(blob);
		let disposed = false;
		let loadedImg: HTMLImageElement | null = null;
		const dispose = (): void => {
			if (disposed) return;
			disposed = true;
			try {
				urlApi.revokeObjectURL(objectUrl);
			} catch {
				// Ignore revoke failures during cleanup.
			}
			if (loadedImg) {
				loadedImg.onload = null;
				loadedImg.onerror = null;
				loadedImg.src = "";
				loadedImg = null;
			}
		};

		try {
			const img = await new Promise<HTMLImageElement>((resolve, reject) => {
				const el = new ImageCtor();
				loadedImg = el;
				el.onload = () => {
					el.onload = null;
					el.onerror = null;
					resolve(el);
				};
				el.onerror = () => {
					el.onload = null;
					el.onerror = null;
					reject(new Error("image-decode-failed"));
				};
				el.src = objectUrl;
			});

			const width = img.naturalWidth || img.width;
			const height = img.naturalHeight || img.height;
			if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
				dispose();
				throw new Error("image-invalid-dimensions");
			}
			return { source: img, width, height, dispose };
		} catch (err) {
			dispose();
			throw err;
		}
	}

	const createBitmapFn: typeof createImageBitmap | undefined =
		typeof win.createImageBitmap === "function"
			? win.createImageBitmap.bind(win)
			: typeof createImageBitmap === "function"
				? createImageBitmap
				: undefined;
	if (typeof createBitmapFn === "function") {
		const bitmap = await createBitmapFn(blob);
		let closed = false;
		const dispose = (): void => {
			if (closed) return;
			closed = true;
			try {
				bitmap.close();
			} catch {
				// Ignore bitmap close errors.
			}
		};
		if (!Number.isFinite(bitmap.width) || !Number.isFinite(bitmap.height) || bitmap.width <= 0 || bitmap.height <= 0) {
			dispose();
			throw new Error("image-invalid-dimensions");
		}
		return { source: bitmap, width: bitmap.width, height: bitmap.height, dispose };
	}

	throw new Error("image-decoder-unavailable");
}

function drawOnCanvas(
	canvas: HTMLCanvasElement,
	ctx: CanvasRenderingContext2D,
	source: CanvasImageSource,
	width: number,
	height: number,
	fillWhiteBackground: boolean,
): void {
	if (canvas.width !== width || canvas.height !== height) {
		canvas.width = width;
		canvas.height = height;
	} else {
		ctx.clearRect(0, 0, width, height);
	}
	ctx.imageSmoothingEnabled = true;
	ctx.imageSmoothingQuality = "high";
	if (fillWhiteBackground) {
		ctx.fillStyle = "#ffffff";
		ctx.fillRect(0, 0, width, height);
	}
	ctx.drawImage(source, 0, 0, width, height);
}

/**
 * Cross-platform zero-binary clipboard image reader & downscaler for Obsidian Desktop.
 * Prefers the active window's Web Clipboard API and falls back cleanly to Electron's clipboard.
 */
export async function readAndEncodeClipboardImage(win: Window): Promise<ClipboardImageResult> {
	let blob = await readImageBlobFromWebClipboard(win);
	if (!blob) {
		blob = readImageBlobFromElectron(win);
	}
	if (!blob) {
		return { ok: false, reason: NO_IMAGE_PIXEL_DATA_REASON };
	}

	let decoded: DecodedImageSource | null = null;
	let canvas: HTMLCanvasElement | null = null;

	try {
		decoded = await decodeImageBlob(win, blob);
		const primaryDims = computeImageScaleDimensions(decoded.width, decoded.height, PRIMARY_MAX_EDGE);

		canvas = win.document.createElement("canvas");
		const ctx = canvas.getContext("2d");
		if (!ctx) {
			return { ok: false, reason: "无法初始化画布以处理剪贴板图片，请重试。" };
		}

		// Step 1: Try lossless PNG first.
		drawOnCanvas(canvas, ctx, decoded.source, primaryDims.width, primaryDims.height, false);
		const pngBase64 = extractBase64FromDataUrl(canvas.toDataURL("image/png"), "data:image/png;base64,");
		if (pngBase64 && estimateBase64ByteLength(pngBase64) <= PNG_MAX_BYTES) {
			return {
				ok: true,
				mimeType: "image/png",
				base64: pngBase64,
				width: primaryDims.width,
				height: primaryDims.height,
			};
		}

		// Step 2: Re-draw over solid white backdrop (avoids black alpha artifacts) and encode JPEG q=0.85.
		drawOnCanvas(canvas, ctx, decoded.source, primaryDims.width, primaryDims.height, true);
		let outWidth = primaryDims.width;
		let outHeight = primaryDims.height;
		let jpegBase64 = extractBase64FromDataUrl(canvas.toDataURL("image/jpeg", 0.85), "data:image/jpeg;base64,");

		// Step 3: If > 600 KB, retry JPEG q=0.75.
		if (jpegBase64 && estimateBase64ByteLength(jpegBase64) > JPEG_Q85_MAX_BYTES) {
			jpegBase64 = extractBase64FromDataUrl(canvas.toDataURL("image/jpeg", 0.75), "data:image/jpeg;base64,");

			// Step 4: If still > 650 KB, redraw at maxEdge=1280 and encode JPEG q=0.72.
			if (jpegBase64 && estimateBase64ByteLength(jpegBase64) > JPEG_Q75_MAX_BYTES) {
				const fallbackDims = computeImageScaleDimensions(decoded.width, decoded.height, FALLBACK_MAX_EDGE);
				drawOnCanvas(canvas, ctx, decoded.source, fallbackDims.width, fallbackDims.height, true);
				jpegBase64 = extractBase64FromDataUrl(canvas.toDataURL("image/jpeg", 0.72), "data:image/jpeg;base64,");
				outWidth = fallbackDims.width;
				outHeight = fallbackDims.height;
			}
		}

		if (jpegBase64) {
			return {
				ok: true,
				mimeType: "image/jpeg",
				base64: jpegBase64,
				width: outWidth,
				height: outHeight,
			};
		}

		if (pngBase64) {
			return {
				ok: true,
				mimeType: "image/png",
				base64: pngBase64,
				width: primaryDims.width,
				height: primaryDims.height,
			};
		}

		return { ok: false, reason: "剪贴板图片编码失败，请重新复制或截屏后再试。" };
	} catch {
		return { ok: false, reason: "剪贴板图片解码失败，请重新复制或截屏后再试。" };
	} finally {
		if (decoded) {
			decoded.dispose();
		}
		if (canvas) {
			canvas.width = 0;
			canvas.height = 0;
		}
	}
}
