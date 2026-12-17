import type { ApiFormat, ReasoningEffort, SelectionAssistantSettings } from "./types.ts";

export const ANTHROPIC_ENDPOINT = "https://api.anthropic.com";
export const DEFAULT_CLAUDE_MODEL = "claude-sonnet-4-6";
export const DEFAULT_OPENAI_ENDPOINT = "http://127.0.0.1:8318/v1";
export const DEFAULT_OPENAI_MODEL = "zai-coding/glm-5.3-flash";
export const DEFAULT_CUSTOM_SECRET = "localcliproxyapi";

export interface ConnectionSettings {
	apiFormat: ApiFormat;
	endpoint: string;
	model: string;
	maxTokens: number;
	reasoningEffort?: ReasoningEffort;
}

export interface Connection {
	format: ApiFormat;
	endpoint: string;
	official: boolean;
	apiKey: string | null;
	model: string;
	maxTokens?: number;
	reasoningEffort?: Exclude<ReasoningEffort, "default">;
}

export interface ApiKeys {
	anthropic: string | null;
	custom: string | null;
	vision?: string | null;
}

export type Endpoint = Omit<Connection, "model" | "maxTokens">;

export class ConfigError extends Error {
	constructor(message?: string) {
		super(message);
		this.name = "ConfigError";
	}
}

export function isLoopbackHost(hostname: string): boolean {
	const low = hostname.trim().toLowerCase();
	return (
		low === "localhost" ||
		low.endsWith(".localhost") ||
		low === "::1" ||
		low === "[::1]" ||
		/^127\.\d+\.\d+\.\d+$/.test(low)
	);
}

export function buildApiHeaders(ep: Endpoint, jsonContent = false): Record<string, string> {
	const headers: Record<string, string> = {};
	if (jsonContent) {
		headers["Content-Type"] = "application/json";
	}
	if (ep.format === "openai") {
		if (ep.apiKey) headers.Authorization = `Bearer ${ep.apiKey}`;
		return headers;
	}
	headers["anthropic-version"] = "2023-06-01";
	if (ep.official) {
		headers["anthropic-dangerous-direct-browser-access"] = "true";
		headers["x-api-key"] = ep.apiKey ?? "";
	} else if (ep.apiKey) {
		headers["x-api-key"] = ep.apiKey;
		headers.Authorization = `Bearer ${ep.apiKey}`;
	}
	return headers;
}

export function normalizeEndpoint(format: ApiFormat, raw: string): string {
	const url = raw.trim().replace(/\/+$/, "");
	return format === "anthropic" ? url.replace(/\/v1(\/messages)?$/, "") : url.replace(/\/chat\/completions$/, "");
}

export function resolveEndpoint(settings: Pick<ConnectionSettings, "apiFormat" | "endpoint">, keys: ApiKeys): Endpoint {
	const format = settings.apiFormat;
	const endpoint = normalizeEndpoint(format, settings.endpoint) || (format === "anthropic" ? ANTHROPIC_ENDPOINT : "");
	if (!endpoint) {
		throw new ConfigError("请在「设置 → Selection Assistant」中填写 OpenAI 兼容服务地址 (Endpoint)。");
	}

	let url: URL;
	try {
		url = new URL(endpoint);
	} catch {
		throw new ConfigError(`Endpoint “${endpoint}” 不是有效的 URL。`);
	}
	if (url.protocol !== "https:" && url.protocol !== "http:") {
		throw new ConfigError("Endpoint 必须以 http:// 或 https:// 开头。");
	}
	if (url.search || url.hash) {
		throw new ConfigError("Endpoint 必须是不含 “?” 或 “#” 的基础 URL。");
	}

	const official = format === "anthropic" && endpoint === ANTHROPIC_ENDPOINT;
	const apiKey = (official ? keys.anthropic : keys.custom) || null;
	if (official && !apiKey) {
		throw new ConfigError("未配置 Anthropic API Key，请在插件设置中绑定 Secret。");
	}
	if (apiKey && url.protocol === "http:" && !isLoopbackHost(url.hostname)) {
		throw new ConfigError("安全拦截：拒绝通过明文 http:// 向非本机地址发送 API Key，请改用 https://。");
	}
	return { format, endpoint, official, apiKey };
}

function resolveReasoningEffort(format: ApiFormat, effort?: ReasoningEffort): Exclude<ReasoningEffort, "default"> | undefined {
	if (format !== "openai") return undefined;
	if (effort === "default") return undefined;
	return effort ?? "none";
}

export function resolveConnection(settings: ConnectionSettings, keys: ApiKeys): Connection {
	const endpoint = resolveEndpoint(settings, keys);
	const model = settings.model.trim() || (endpoint.official ? DEFAULT_CLAUDE_MODEL : "");
	if (!model) {
		throw new ConfigError("请在「设置 → Selection Assistant」中填写模型名称。");
	}
	const reasoningEffort = resolveReasoningEffort(endpoint.format, settings.reasoningEffort);
	return {
		...endpoint,
		model,
		maxTokens: settings.maxTokens > 0 ? Math.floor(settings.maxTokens) : undefined,
		...(reasoningEffort ? { reasoningEffort } : {}),
	};
}

export type VisionConnectionSettings = Pick<
	SelectionAssistantSettings,
	| "apiFormat"
	| "endpoint"
	| "model"
	| "maxTokens"
	| "reasoningEffort"
	| "screenshotVisionUseMain"
	| "screenshotVisionApiFormat"
	| "screenshotVisionEndpoint"
	| "screenshotVisionModel"
>;

export function resolveVisionConnection(settings: VisionConnectionSettings, keys: ApiKeys): Connection {
	if (settings.screenshotVisionUseMain) {
		const conn = resolveConnection(settings, keys);
		const { reasoningEffort: _omitted, ...withoutReasoning } = conn;
		return withoutReasoning;
	}

	const format = settings.screenshotVisionApiFormat;
	const normalizedEp = normalizeEndpoint(format, settings.screenshotVisionEndpoint);
	if (format === "openai" && !normalizedEp) {
		throw new ConfigError("请在「设置 → 截图与唤起 → 截图翻译」中填写视觉模型的 OpenAI 兼容服务地址 (Endpoint)。");
	}

	const visionKeys: ApiKeys = {
		anthropic: keys.vision ?? null,
		custom: keys.vision ?? null,
	};

	try {
		return resolveConnection(
			{
				apiFormat: format,
				endpoint: settings.screenshotVisionEndpoint,
				model: settings.screenshotVisionModel,
				maxTokens: settings.maxTokens,
				reasoningEffort: "default",
			},
			visionKeys,
		);
	} catch (err) {
		if (err instanceof ConfigError) {
			if (err.message.includes("API Key") && err.message.includes("未配置")) {
				throw new ConfigError("未配置视觉模型 API Key，请在「设置 → 截图与唤起 → 截图翻译」中绑定视觉模型 Secret。");
			}
			if (err.message.includes("模型名称")) {
				throw new ConfigError("请在「设置 → 截图与唤起 → 截图翻译」中填写视觉模型名称。");
			}
			if (!err.message.includes("视觉模型")) {
				throw new ConfigError(`视觉模型配置错误：${err.message}`);
			}
		}
		throw err;
	}
}
