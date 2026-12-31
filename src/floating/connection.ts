import { ConfigError } from "./types.ts";
import type { ApiFormat, FloatingCompanionSettings, ReasoningEffort } from "./types.ts";

export interface ApiKeys {
	anthropic: string | null;
	custom: string | null;
}

export interface EndpointConnection {
	format: ApiFormat;
	endpoint: string;
	official: boolean;
	apiKey: string | null;
}

export interface Connection extends EndpointConnection {
	model: string;
	maxTokens?: number;
	reasoningEffort?: Exclude<ReasoningEffort, "default">;
}

const DEFAULT_ANTHROPIC_ENDPOINT = "https://api.anthropic.com";

export function isLoopbackHost(hostname: string): boolean {
	const cleaned = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
	if (
		cleaned === "localhost" ||
		cleaned === "localhost.localdomain" ||
		cleaned === "::1" ||
		cleaned === "0:0:0:0:0:0:0:1"
	) {
		return true;
	}
	return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(cleaned);
}

export function normalizeEndpoint(format: ApiFormat, raw: string): string {
	const trimmed = raw.trim();
	if (format === "openai" && !trimmed) {
		throw new ConfigError("请在「设置 → Selection Assistant」中填写 OpenAI 兼容服务地址 (Endpoint)。");
	}
	const candidate = trimmed || DEFAULT_ANTHROPIC_ENDPOINT;

	let parsed: URL;
	try {
		parsed = new URL(candidate);
	} catch {
		throw new ConfigError(`Invalid API endpoint URL: "${candidate}"`);
	}

	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new ConfigError(`Unsupported endpoint protocol "${parsed.protocol}"; use http or https`);
	}

	if (parsed.search || parsed.hash) {
		throw new ConfigError("Endpoint 必须是不含 “?” 或 “#” 的基础 URL。");
	}

	if (parsed.protocol === "http:" && !isLoopbackHost(parsed.hostname)) {
		throw new ConfigError(`Remote endpoint "${parsed.hostname}" must use HTTPS`);
	}

	let pathname = parsed.pathname.replace(/\/+$/, "");
	if (format === "openai") {
		if (pathname.endsWith("/chat/completions")) {
			pathname = pathname.slice(0, -"/chat/completions".length);
		}
		if (!pathname) {
			pathname = "/v1";
		}
	} else {
		if (pathname.endsWith("/v1/messages")) {
			pathname = pathname.slice(0, -"/v1/messages".length);
		} else if (pathname.endsWith("/v1")) {
			pathname = pathname.slice(0, -"/v1".length);
		}
	}

	return `${parsed.origin}${pathname}`;
}

export function buildApiHeaders(conn: EndpointConnection, jsonContent = true): Record<string, string> {
	const headers: Record<string, string> = {};
	if (jsonContent) {
		headers["Content-Type"] = "application/json";
	}
	if (conn.format === "anthropic") {
		headers["anthropic-version"] = "2023-06-01";
		if (conn.official) {
			headers["anthropic-dangerous-direct-browser-access"] = "true";
			headers["x-api-key"] = conn.apiKey ?? "";
		} else if (conn.apiKey) {
			headers["x-api-key"] = conn.apiKey;
			headers["Authorization"] = `Bearer ${conn.apiKey}`;
		}
	} else if (conn.apiKey) {
		headers["Authorization"] = `Bearer ${conn.apiKey}`;
	}
	return headers;
}

export function resolveEndpointConnection(
	settings: Pick<FloatingCompanionSettings, "apiFormat" | "endpoint">,
	keys: ApiKeys,
): EndpointConnection {
	const endpoint = normalizeEndpoint(settings.apiFormat, settings.endpoint);
	const parsed = new URL(endpoint);
	const loopback = isLoopbackHost(parsed.hostname);
	const official =
		settings.apiFormat === "anthropic"
			? parsed.hostname.toLowerCase() === "api.anthropic.com"
			: parsed.hostname.toLowerCase() === "api.openai.com";

	const anthropicKey = keys.anthropic?.trim() || null;
	const customKey = keys.custom?.trim() || null;

	// Never fall back across credential slots: official api.anthropic.com uses anthropicKey only;
	// all custom/proxy or OpenAI-compatible endpoints use customKey only.
	const apiKey: string | null =
		settings.apiFormat === "anthropic" && official ? anthropicKey : customKey;

	if (!apiKey && (official || !loopback)) {
		const keyKind = settings.apiFormat === "anthropic" && official ? "Anthropic" : "Custom/OpenAI API";
		throw new ConfigError(`Missing ${keyKind} key for endpoint ${endpoint}`);
	}

	return {
		format: settings.apiFormat,
		endpoint,
		official,
		apiKey,
	};
}

export function resolveConnection(settings: FloatingCompanionSettings, keys: ApiKeys): Connection {
	const base = resolveEndpointConnection(settings, keys);
	const model = settings.model.trim();
	if (!model) {
		throw new ConfigError("Model is not selected — choose an available model or enter a Model ID in settings");
	}

	const conn: Connection = {
		...base,
		model,
	};

	if (settings.maxTokens > 0) {
		conn.maxTokens = Math.floor(settings.maxTokens);
	}
	if (settings.reasoningEffort && settings.reasoningEffort !== "default") {
		conn.reasoningEffort = settings.reasoningEffort;
	}

	return conn;
}
