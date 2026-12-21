import { buildApiHeaders, type Connection } from "./connection.ts";
import { raceWithAbort, sseData } from "./sse.ts";
import {
	ApiError,
	TranslationCancelled,
	type ApiErrorKind,
	type FetchFn,
	type Prompt,
	type TranslateResult,
	type TranslationJob,
} from "./types.ts";

export function httpStatusToErrorKind(status: number): ApiErrorKind {
	if (status === 401 || status === 403) return "auth";
	if (status === 404) return "not_found";
	if (status === 429) return "rate_limit";
	if (status >= 500) return "server";
	if (status === 400) return "bad_request";
	return "unknown";
}

function jsonErrorDetail(json: any): string | undefined {
	const detail = json?.error?.message ?? json?.error ?? json?.message ?? json?.detail;
	if (!detail) return undefined;
	return typeof detail === "string" ? detail : JSON.stringify(detail);
}

export function errorDetail(raw: string): string {
	try {
		const detail = jsonErrorDetail(JSON.parse(raw));
		if (detail) return detail;
	} catch {
		// not JSON
	}
	return raw.trim().slice(0, 300);
}

function describeHttpErrorBody(status: number, raw: string, conn: Connection): string {
	const detail = errorDetail(raw);
	const suffix = detail ? `: ${detail}` : "";
	switch (status) {
		case 401:
		case 403:
			return `${conn.endpoint} 拒绝了 API Key (${status})${suffix}`;
		case 404:
			return `未找到接口或模型 (404)，请检查 Endpoint 和模型名${suffix}`;
		case 429:
			return `${conn.endpoint} 触发限流 (429)${suffix}`;
		default:
			return `${conn.endpoint} 返回错误 ${status}${suffix}`;
	}
}

export const VISION_UNSUPPORTED_MESSAGE =
	process.platform === "darwin"
		? "当前模型不支持图像输入（Vision），可改用本地 macOS Vision OCR 或在设置中配置支持视觉的模型。"
		: "当前模型不支持图像输入（Vision），可改用本地 WinRT OCR 或在设置中配置支持视觉的模型。";

const MAX_CAPABILITY_CACHE_ENTRIES = 64;
const unsupportedReasoningCache = new Map<string, true>();
const unsupportedVisionCache = new Map<string, true>();

const VISION_UNSUPPORTED_RE =
	/image_url|vision|multimodal|image\s+input|does\s+not\s+support\s+images?|cannot\s+(?:process|read|accept)\s+images?|unsupported\s+(?:content|media)\s*type|images?\s+(?:are|is)\s+not\s+supported|not\s+a\s+multimodal|image\s+blocks?\s+(?:are|is)\s+not\s+supported|不支持(?:图片|图像|视觉|多模态)/i;

function modelCapabilityKey(conn: Pick<Connection, "endpoint" | "model"> & { format?: Connection["format"] }): string {
	return `${conn.format ?? "openai"}::${conn.endpoint}::${conn.model}`;
}

function markCachedCapability(cache: Map<string, true>, key: string): void {
	if (cache.has(key)) {
		cache.delete(key);
	} else if (cache.size >= MAX_CAPABILITY_CACHE_ENTRIES) {
		const oldest = cache.keys().next().value;
		if (oldest !== undefined) cache.delete(oldest);
	}
	cache.set(key, true);
}

export function isModelVisionMarkedUnsupported(conn: Pick<Connection, "endpoint" | "model"> & { format?: Connection["format"] }): boolean {
	return unsupportedVisionCache.has(modelCapabilityKey(conn));
}

export function markModelVisionUnsupported(conn: Pick<Connection, "endpoint" | "model"> & { format?: Connection["format"] }): void {
	markCachedCapability(unsupportedVisionCache, modelCapabilityKey(conn));
}

export function clearModelCapabilityCaches(): void {
	unsupportedReasoningCache.clear();
	unsupportedVisionCache.clear();
}

export function isVisionUnsupportedError(status: number, rawBody: string): boolean {
	if (status !== 400 && status !== 422) return false;
	if (/model_not_found/i.test(rawBody)) return false;
	return VISION_UNSUPPORTED_RE.test(rawBody);
}

function shouldRetryWithoutReasoning(status: number, rawBody: string): boolean {
	if (status !== 400 || /model_not_found/i.test(rawBody)) return false;
	return /reasoning|effort|unknown|unrecognized|unsupported|extra|not permitted|additional properties|cannot be disabled/i.test(rawBody);
}

export function stripThinking(text: string): string {
	return text.replace(/^\s*<think>[\s\S]*?<\/think>/, "");
}

export function translateWithOpenAI(
	conn: Connection,
	prompt: Prompt,
	onText: (delta: string) => void,
	fetchFn: FetchFn,
	onReasoning?: (delta: string) => void,
): TranslationJob {
	const controller = new AbortController();

	const result = (async (): Promise<TranslateResult> => {
		const hasImage = Boolean(prompt.image);
		const capKey = modelCapabilityKey(conn);
		if (hasImage && unsupportedVisionCache.has(capKey)) {
			throw new ApiError(VISION_UNSUPPORTED_MESSAGE, "vision_unsupported", 400);
		}

		const headers = buildApiHeaders(conn, true);
		const userContent = prompt.image
			? [
					{ type: "text", text: prompt.user },
					{
						type: "image_url",
						image_url: {
							url: `data:${prompt.image.mimeType};base64,${prompt.image.base64}`,
							detail: "auto",
						},
					},
				]
			: prompt.user;
		const basePayload = {
			model: conn.model,
			stream: true,
			messages: [
				{ role: "system", content: prompt.system },
				{ role: "user", content: userContent },
			],
			...(conn.maxTokens ? { max_tokens: conn.maxTokens } : {}),
		};
		const sendRequest = (includeReasoning: boolean) =>
			fetchFn(`${conn.endpoint}/chat/completions`, {
				method: "POST",
				headers,
				body: JSON.stringify(
					includeReasoning && conn.reasoningEffort ? { ...basePayload, reasoning_effort: conn.reasoningEffort } : basePayload,
				),
				signal: controller.signal,
			});

		let text = "";
		let finishReason: string | null = null;
		try {
			const canSendReasoning = !hasImage && Boolean(conn.reasoningEffort) && !unsupportedReasoningCache.has(capKey);
			let res = await sendRequest(canSendReasoning);
			if (!res.ok) {
				const rawError = await raceWithAbort(res.text(), controller.signal).catch(() => "");
				if (hasImage && isVisionUnsupportedError(res.status, rawError)) {
					markModelVisionUnsupported(conn);
					throw new ApiError(VISION_UNSUPPORTED_MESSAGE, "vision_unsupported", res.status);
				}
				if (canSendReasoning && shouldRetryWithoutReasoning(res.status, rawError)) {
					markCachedCapability(unsupportedReasoningCache, capKey);
					res = await sendRequest(false);
					if (!res.ok) {
						const retryRaw = await raceWithAbort(res.text(), controller.signal).catch(() => "");
						throw new ApiError(
							describeHttpErrorBody(res.status, retryRaw, conn),
							httpStatusToErrorKind(res.status),
							res.status,
						);
					}
				} else {
					throw new ApiError(
						describeHttpErrorBody(res.status, rawError, conn),
						httpStatusToErrorKind(res.status),
						res.status,
					);
				}
			}

			if (res.body && (res.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")) {
				let sawDone = false;
				for await (const data of sseData(res.body, controller.signal)) {
					if (!data) continue;
					if (data === "[DONE]") {
						sawDone = true;
						break;
					}
					let chunk: any;
					try {
						chunk = JSON.parse(data);
					} catch {
						continue;
					}
					if (chunk.error) throw new ApiError(jsonErrorDetail(chunk) ?? "OpenAI API stream error", "stream");
					const choice = chunk.choices?.[0];
					const reasoning = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
					if (typeof reasoning === "string" && reasoning) onReasoning?.(reasoning);
					const delta = choice?.delta?.content;
					if (typeof delta === "string" && delta) {
						text += delta;
						onText(delta);
					}
					if (typeof choice?.finish_reason === "string" && choice.finish_reason.length > 0) {
						finishReason = choice.finish_reason;
					}
				}
				if (!sawDone && !finishReason) {
					throw new ApiError("流式输出意外中断（连接提前关闭），请重试。", "stream");
				}
			} else {
				const json = await raceWithAbort(res.json(), controller.signal);
				if (json.error) throw new ApiError(jsonErrorDetail(json) ?? "OpenAI API stream error", "stream");
				const choice = json.choices?.[0];
				text = choice?.message?.content ?? "";
				finishReason = choice?.finish_reason ?? null;
				if (text) onText(text);
			}
		} catch (err) {
			if (controller.signal.aborted) throw new TranslationCancelled();
			if (err instanceof TypeError) throw new ApiError(`无法连接 ${conn.endpoint}: ${err.message}`, "network");
			if (err instanceof DOMException) throw new ApiError(`流式连接中断: ${err.message}`, "stream");
			throw err;
		}

		if (finishReason === "content_filter") throw new ApiError("模型内容策略拦截了本次翻译。", "content_filter");
		text = stripThinking(text).trim();
		if (!text) throw new ApiError("模型返回了空译文。", "empty");
		return { text, truncated: finishReason === "length" };
	})();

	return { result, cancel: () => controller.abort() };
}
