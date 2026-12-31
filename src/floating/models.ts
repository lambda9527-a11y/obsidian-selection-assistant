import { buildApiHeaders, type EndpointConnection } from "./connection.ts";
import { raceWithAbort } from "./sse.ts";
import { ApiError, TranslationCancelled } from "./types.ts";
import type { ApiErrorKind, AvailableModelInfo, FetchFn } from "./types.ts";

const MAX_MODEL_PAGES = 10;
const GENERIC_OWNER_NAMES = new Set(["system", "user", "default", "custom", "model", "models"]);

export interface ModelProviderGroup {
	provider: string;
	models: AvailableModelInfo[];
}

function mapStatusToErrorKind(status: number): ApiErrorKind {
	if (status === 401 || status === 403) return "auth";
	if (status === 404) return "not_found";
	if (status === 429) return "rate_limit";
	if (status === 400 || status === 422) return "bad_request";
	if (status >= 500 && status <= 599) return "server";
	return "unknown";
}

function extractModelErrorDetail(rawBody: string, status: number): string {
	const trimmed = rawBody.trim();
	if (trimmed) {
		try {
			const parsed = JSON.parse(trimmed) as {
				error?: { message?: string } | string;
				message?: string;
				detail?: string;
			};
			if (typeof parsed.error === "string" && parsed.error.trim()) {
				return parsed.error.trim();
			}
			if (parsed.error && typeof parsed.error === "object" && parsed.error.message?.trim()) {
				return parsed.error.message.trim();
			}
			if (typeof parsed.message === "string" && parsed.message.trim()) {
				return parsed.message.trim();
			}
			if (typeof parsed.detail === "string" && parsed.detail.trim()) {
				return parsed.detail.trim();
			}
		} catch {
			return trimmed.slice(0, 240);
		}
	}
	return `HTTP ${status}`;
}

function inferProviderName(id: string, rawEntry: Record<string, unknown> | null, fallbackFormat: string): string {
	const slashIdx = id.indexOf("/");
	const slashPrefix = slashIdx > 0 ? id.slice(0, slashIdx).trim() : "";

	if (rawEntry) {
		const candidate =
			typeof rawEntry.owned_by === "string"
				? rawEntry.owned_by
				: typeof rawEntry.provider === "string"
					? rawEntry.provider
					: typeof rawEntry.organization === "string"
						? rawEntry.organization
						: "";
		const cleaned = candidate.trim();
		if (cleaned && (!GENERIC_OWNER_NAMES.has(cleaned.toLowerCase()) || !slashPrefix)) {
			return cleaned;
		}
	}

	if (slashPrefix) {
		return slashPrefix;
	}
	return fallbackFormat === "anthropic" ? "anthropic" : "";
}

export function parseAvailableModelsPayload(
	json: unknown,
	fallbackFormat: "openai" | "anthropic" = "openai",
): AvailableModelInfo[] {
	let entries: unknown[] = [];
	if (Array.isArray(json)) {
		entries = json;
	} else if (json && typeof json === "object") {
		const rec = json as Record<string, unknown>;
		if (Array.isArray(rec.data)) {
			entries = rec.data;
		} else if (Array.isArray(rec.models)) {
			entries = rec.models;
		}
	}

	const byId = new Map<string, AvailableModelInfo>();
	for (const item of entries) {
		if (typeof item === "string") {
			const id = item.trim();
			if (id && !byId.has(id)) {
				byId.set(id, {
					id,
					provider: inferProviderName(id, null, fallbackFormat),
				});
			}
			continue;
		}
		if (!item || typeof item !== "object") {
			continue;
		}
		const obj = item as Record<string, unknown>;
		const rawId =
			typeof obj.id === "string"
				? obj.id
				: typeof obj.name === "string"
					? obj.name
					: typeof obj.model === "string"
						? obj.model
						: "";
		const id = rawId.trim();
		if (!id || byId.has(id)) {
			continue;
		}
		const provider = inferProviderName(id, obj, fallbackFormat);
		const displayName =
			typeof obj.display_name === "string" && obj.display_name.trim()
				? obj.display_name.trim()
				: typeof obj.displayName === "string" && obj.displayName.trim()
					? obj.displayName.trim()
					: undefined;
		byId.set(id, displayName ? { id, provider, displayName } : { id, provider });
	}

	return sortAvailableModels(Array.from(byId.values()));
}

export function sortAvailableModels(models: readonly AvailableModelInfo[]): AvailableModelInfo[] {
	return [...models].sort((a, b) => {
		const pa = a.provider.trim();
		const pb = b.provider.trim();
		if (Boolean(pa) !== Boolean(pb)) {
			return pa ? -1 : 1;
		}
		const pCmp = pa.localeCompare(pb, undefined, { sensitivity: "base", numeric: true });
		if (pCmp !== 0) return pCmp;
		return a.id.localeCompare(b.id, undefined, { sensitivity: "base", numeric: true });
	});
}

export function groupModelsByProvider(models: readonly AvailableModelInfo[]): ModelProviderGroup[] {
	const groups = new Map<string, { label: string; models: AvailableModelInfo[] }>();
	for (const m of models) {
		const rawProvider = m.provider.trim();
		const normKey = rawProvider ? rawProvider.toLowerCase() : "__other__";
		let bucket = groups.get(normKey);
		if (!bucket) {
			bucket = {
				label: rawProvider || "Other",
				models: [],
			};
			groups.set(normKey, bucket);
		}
		bucket.models.push(m);
	}
	return Array.from(groups.values()).map((g) => ({
		provider: g.label,
		models: g.models,
	}));
}

async function performModelsGet(
	fetchFn: FetchFn,
	url: string,
	headers: Record<string, string>,
	signal: AbortSignal,
): Promise<Response> {
	try {
		const res = await raceWithAbort(
			fetchFn(url, {
				method: "GET",
				headers,
				redirect: "error",
				signal,
			}),
			signal,
		);
		if (res.redirected || (res.status >= 300 && res.status < 400 && res.status !== 304)) {
			throw new ApiError(
				`HTTP redirect (${res.status}) disallowed for credentialed API request`,
				"bad_request",
				res.status,
			);
		}
		return res;
	} catch (err) {
		if (err instanceof TranslationCancelled || err instanceof ApiError) {
			throw err;
		}
		if (signal.aborted) {
			throw new TranslationCancelled();
		}
		if (err instanceof TypeError && /redirect/i.test(err.message)) {
			throw new ApiError(err.message, "bad_request");
		}
		const msg = err instanceof Error ? err.message : String(err);
		throw new ApiError(`Cannot connect to ${url}: ${msg}`, "network");
	}
}

export async function listAvailableModels(
	conn: EndpointConnection,
	fetchFn: FetchFn,
	signal?: AbortSignal,
): Promise<AvailableModelInfo[]> {
	const effectiveSignal = signal ?? new AbortController().signal;
	const headers = buildApiHeaders(conn, false);
	const merged = new Map<string, AvailableModelInfo>();
	let afterId: string | undefined;
	let usePlainModelsPath = conn.format === "openai";

	for (let page = 0; page < MAX_MODEL_PAGES; page++) {
		const cursorQuery = afterId ? `&after_id=${encodeURIComponent(afterId)}` : "";
		const url = usePlainModelsPath
			? `${conn.endpoint}/models${afterId ? `?limit=1000${cursorQuery}` : ""}`
			: `${conn.endpoint}/v1/models?limit=1000${cursorQuery}`;

		let res = await performModelsGet(fetchFn, url, headers, effectiveSignal);
		if (res.status === 404 && !usePlainModelsPath && page === 0 && !conn.official) {
			// Custom Anthropic-compatible gateways sometimes expose `/models` directly.
			usePlainModelsPath = true;
			res = await performModelsGet(fetchFn, `${conn.endpoint}/models`, headers, effectiveSignal);
		}

		if (!res.ok) {
			const rawBody = await res.text().catch(() => "");
			const detail = extractModelErrorDetail(rawBody, res.status);
			throw new ApiError(
				`Failed to fetch model list (${res.status}): ${detail}`,
				mapStatusToErrorKind(res.status),
				res.status,
			);
		}

		const rawText = await res.text();
		let parsed: unknown;
		try {
			parsed = JSON.parse(rawText);
		} catch {
			throw new ApiError(
				`${conn.endpoint} returned an invalid JSON payload for model list`,
				"bad_request",
				res.status,
			);
		}

		for (const info of parseAvailableModelsPayload(parsed, conn.format)) {
			if (!merged.has(info.id)) {
				merged.set(info.id, info);
			}
		}

		const rec = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
		if (
			conn.format !== "anthropic" ||
			rec?.has_more !== true ||
			typeof rec.last_id !== "string" ||
			!rec.last_id ||
			rec.last_id === afterId
		) {
			break;
		}
		afterId = rec.last_id;
	}

	return sortAvailableModels(Array.from(merged.values()));
}
