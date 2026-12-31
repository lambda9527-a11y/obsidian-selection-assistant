import type { SecretGuardVerdict } from "./types.ts";

const PEM_PRIVATE_KEY_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const KNOWN_API_KEY_RE =
	/(?:^|[\s"'`=:(])(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[0-9A-Za-z-]{10,})/;
const JWT_RE = /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/;
const CREDENTIAL_ASSIGNMENT_RE =
	/\b(?:password|passwd|pwd|api_key|apikey|client_secret|access_token|secret_key|auth_token|private_key)\s*[:=]\s*["']?[^\s"']{4,}/i;

const URL_LIKE_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const PATH_PREFIX_RE = /^(?:\/|\.\/|\.\.\/|~\/|[A-Za-z]:[\\/])/;
const MULTI_SEGMENT_PATH_RE = /^[\w.-]+(?:[\\/][\w.-]+){2,}$/;

function shannonEntropy(token: string): number {
	const counts = new Map<string, number>();
	for (const ch of token) {
		counts.set(ch, (counts.get(ch) ?? 0) + 1);
	}
	const len = token.length;
	let entropy = 0;
	for (const count of counts.values()) {
		const p = count / len;
		entropy -= p * Math.log2(p);
	}
	return entropy;
}

function countCharClasses(token: string): number {
	let classes = 0;
	if (/[a-z]/.test(token)) classes++;
	if (/[A-Z]/.test(token)) classes++;
	if (/[0-9]/.test(token)) classes++;
	if (/[^A-Za-z0-9]/.test(token)) classes++;
	return classes;
}

function isHighEntropyToken(trimmed: string): boolean {
	if (trimmed.length < 24 || trimmed.length > 256 || /\s/.test(trimmed)) {
		return false;
	}
	if (URL_LIKE_RE.test(trimmed) || PATH_PREFIX_RE.test(trimmed) || MULTI_SEGMENT_PATH_RE.test(trimmed)) {
		return false;
	}
	if (countCharClasses(trimmed) < 3) {
		return false;
	}
	return shannonEntropy(trimmed) >= 3.8;
}

function maskToken(token: string): string {
	if (token.length <= 8) {
		return "***";
	}
	if (token.length <= 16) {
		return `${token.slice(0, 2)}***${token.slice(-2)}`;
	}
	return `${token.slice(0, 4)}...${token.slice(-4)}`;
}

export function maskSecretPreview(text: string): string {
	const normalized = text.trim().replace(/\s+/g, " ");
	if (!normalized) {
		return "(empty)";
	}
	if (!normalized.includes(" ")) {
		return maskToken(normalized);
	}
	const redacted = normalized
		.replace(
			/\b(password|passwd|pwd|api_key|apikey|client_secret|access_token|secret_key|auth_token|private_key)(\s*[:=]\s*)["']?([^\s"']+)["']?/gi,
			(_m, key: string, sep: string, val: string) => `${key}${sep}${maskToken(val)}`,
		)
		.replace(/[A-Za-z0-9+/_-]{18,}={0,2}/g, (match) => maskToken(match));
	return redacted.length > 80 ? `${redacted.slice(0, 77)}...` : redacted;
}

export function evaluateClipboardSecretGuard(
	text: string,
	opts: { enabled: boolean; clipboardExcludedByOs: boolean; hasRichFormat: boolean },
): SecretGuardVerdict {
	if (!opts.enabled) {
		return { blocked: false, reason: "", maskedPreview: "" };
	}

	const trimmed = text.trim();

	// Treat OS monitor-exclusion formats (ExcludeClipboardContentFromMonitorProcessing / ClipboardViewerIgnore)
	// as authoritative regardless of rich-text formats or whitespace.
	if (opts.clipboardExcludedByOs) {
		return {
			blocked: true,
			reason: "Clipboard marked excluded/sensitive by OS",
			maskedPreview: maskSecretPreview(trimmed),
		};
	}

	if (!trimmed) {
		return { blocked: false, reason: "", maskedPreview: "" };
	}

	if (PEM_PRIVATE_KEY_RE.test(trimmed)) {
		return {
			blocked: true,
			reason: "Detected PEM private key",
			maskedPreview: maskSecretPreview(trimmed),
		};
	}

	if (KNOWN_API_KEY_RE.test(trimmed)) {
		return {
			blocked: true,
			reason: "Detected API key or token prefix",
			maskedPreview: maskSecretPreview(trimmed),
		};
	}

	if (JWT_RE.test(trimmed)) {
		return {
			blocked: true,
			reason: "Detected JSON Web Token (JWT)",
			maskedPreview: maskSecretPreview(trimmed),
		};
	}

	if (CREDENTIAL_ASSIGNMENT_RE.test(trimmed)) {
		return {
			blocked: true,
			reason: "Detected credential assignment",
			maskedPreview: maskSecretPreview(trimmed),
		};
	}

	if (isHighEntropyToken(trimmed)) {
		return {
			blocked: true,
			reason: "Detected high-entropy secret token",
			maskedPreview: maskSecretPreview(trimmed),
		};
	}

	return { blocked: false, reason: "", maskedPreview: "" };
}
