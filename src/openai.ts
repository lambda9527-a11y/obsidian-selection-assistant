import { buildApiHeaders, type Connection } from "./connection.ts";
import { sseData } from "./sse.ts";
import { TranslationCancelled, type FetchFn, type Prompt, type TranslateResult, type TranslationJob } from "./types.ts";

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
		const headers = buildApiHeaders(conn, true);
		const basePayload = {
			model: conn.model,
			stream: true,
			messages: [
				{ role: "system", content: prompt.system },
				{ role: "user", content: prompt.user },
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
			let res = await sendRequest(Boolean(conn.reasoningEffort));
			if (!res.ok) {
				const rawError = await res.text().catch(() => "");
				if (conn.reasoningEffort && shouldRetryWithoutReasoning(res.status, rawError)) {
					res = await sendRequest(false);
					if (!res.ok) throw new Error(describeHttpErrorBody(res.status, await res.text().catch(() => ""), conn));
				} else {
					throw new Error(describeHttpErrorBody(res.status, rawError, conn));
				}
			}

			if (res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")) {
				for await (const data of sseData(res.body)) {
					if (!data) continue;
					if (data === "[DONE]") break;
					let chunk: any;
					try {
						chunk = JSON.parse(data);
					} catch {
						continue;
					}
					if (chunk.error) throw new Error(jsonErrorDetail(chunk) ?? "OpenAI API stream error");
					const choice = chunk.choices?.[0];
					const reasoning = choice?.delta?.reasoning_content ?? choice?.delta?.reasoning;
					if (typeof reasoning === "string" && reasoning) onReasoning?.(reasoning);
					const delta = choice?.delta?.content;
					if (typeof delta === "string" && delta) {
						text += delta;
						onText(delta);
					}
					finishReason = choice?.finish_reason ?? finishReason;
				}
			} else {
				const json = await res.json();
				if (json.error) throw new Error(jsonErrorDetail(json));
				const choice = json.choices?.[0];
				text = choice?.message?.content ?? "";
				finishReason = choice?.finish_reason ?? null;
				if (text) onText(text);
			}
		} catch (err) {
			if (controller.signal.aborted) throw new TranslationCancelled();
			if (err instanceof TypeError) throw new Error(`无法连接 ${conn.endpoint}: ${err.message}`);
			throw err;
		}

		if (finishReason === "content_filter") throw new Error("模型内容策略拦截了本次翻译。");
		text = stripThinking(text).trim();
		if (!text) throw new Error("模型返回了空译文。");
		return { text, truncated: finishReason === "length" };
	})();

	return { result, cancel: () => controller.abort() };
}
