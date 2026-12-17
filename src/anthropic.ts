import { buildApiHeaders, type Connection } from "./connection.ts";
import {
	clearModelCapabilityCaches,
	errorDetail,
	httpStatusToErrorKind,
	isModelVisionMarkedUnsupported,
	isVisionUnsupportedError,
	markModelVisionUnsupported,
	stripThinking,
	VISION_UNSUPPORTED_MESSAGE,
} from "./openai.ts";
import { raceWithAbort, sseData } from "./sse.ts";
import { ApiError, TranslationCancelled, type FetchFn, type Prompt, type TranslateResult, type TranslationJob } from "./types.ts";

export { clearModelCapabilityCaches, isVisionUnsupportedError };

/**
 * Lightweight dependency-free Anthropic Messages API streaming client.
 */
export function translateWithAnthropic(
	conn: Connection,
	prompt: Prompt,
	onText: (delta: string) => void,
	fetchFn: FetchFn,
): TranslationJob {
	const controller = new AbortController();

	const result = (async (): Promise<TranslateResult> => {
		const hasImage = Boolean(prompt.image);
		if (hasImage && isModelVisionMarkedUnsupported(conn)) {
			throw new ApiError(VISION_UNSUPPORTED_MESSAGE, "vision_unsupported", 400);
		}

		const headers = buildApiHeaders(conn, true);
		const userContent = prompt.image
			? [
					{
						type: "image",
						source: {
							type: "base64",
							media_type: prompt.image.mimeType,
							data: prompt.image.base64,
						},
					},
					{ type: "text", text: prompt.user },
				]
			: prompt.user;

		const payload = {
			model: conn.model,
			max_tokens: conn.maxTokens ?? 4096,
			stream: true,
			system: prompt.system,
			messages: [{ role: "user", content: userContent }],
		};

		let text = "";
		let stopReason: string | null = null;

		try {
			const res = await fetchFn(`${conn.endpoint}/v1/messages`, {
				method: "POST",
				headers,
				body: JSON.stringify(payload),
				signal: controller.signal,
			});
			if (!res.ok) {
				const rawError = await raceWithAbort(res.text(), controller.signal).catch(() => "");
				if (hasImage && isVisionUnsupportedError(res.status, rawError)) {
					markModelVisionUnsupported(conn);
					throw new ApiError(VISION_UNSUPPORTED_MESSAGE, "vision_unsupported", res.status);
				}
				const detail = errorDetail(rawError);
				throw new ApiError(
					`${conn.endpoint} 返回错误 ${res.status}${detail ? `: ${detail}` : ""}`,
					httpStatusToErrorKind(res.status),
					res.status,
				);
			}

			if (res.body && (res.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream")) {
				let sawMessageStop = false;
				for await (const data of sseData(res.body, controller.signal)) {
					if (!data) continue;
					if (data === "[DONE]") {
						sawMessageStop = true;
						break;
					}
					let ev: any;
					try {
						ev = JSON.parse(data);
					} catch {
						continue;
					}
					if (ev.type === "error") {
						throw new ApiError(ev.error?.message ?? "Anthropic API stream error", "stream");
					}
					if (ev.type === "message_stop") {
						sawMessageStop = true;
						break;
					}
					if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && typeof ev.delta.text === "string") {
						text += ev.delta.text;
						onText(ev.delta.text);
					}
					if (ev.type === "message_delta" && typeof ev.delta?.stop_reason === "string" && ev.delta.stop_reason.length > 0) {
						stopReason = ev.delta.stop_reason;
					}
				}
				if (!sawMessageStop && !stopReason) {
					throw new ApiError("流式输出意外中断（连接提前关闭），请重试。", "stream");
				}
			} else {
				const json = await raceWithAbort(res.json(), controller.signal);
				if (json?.type === "error" || json?.error) {
					const detail =
						typeof json?.error?.message === "string"
							? json.error.message
							: typeof json?.error === "string"
								? json.error
								: "Anthropic API stream error";
					throw new ApiError(detail, "stream");
				}
				stopReason = json.stop_reason ?? null;
				const blocks = Array.isArray(json.content) ? json.content : [];
				text = blocks
					.flatMap((b: any) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : []))
					.join("");
				if (text) onText(text);
			}
		} catch (err) {
			if (controller.signal.aborted) throw new TranslationCancelled();
			if (err instanceof TypeError) throw new ApiError(`无法连接 ${conn.endpoint}: ${err.message}`, "network");
			if (err instanceof DOMException) throw new ApiError(`流式连接中断: ${err.message}`, "stream");
			throw err;
		}

		if (stopReason === "refusal") throw new ApiError("模型拒绝了本次翻译请求。", "content_filter");
		text = stripThinking(text).trim();
		if (!text) throw new ApiError("模型返回了空译文。", "empty");
		return { text, truncated: stopReason === "max_tokens" };
	})();

	return { result, cancel: () => controller.abort() };
}
