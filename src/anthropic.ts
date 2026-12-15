import { buildApiHeaders, type Connection } from "./connection.ts";
import { errorDetail, stripThinking } from "./openai.ts";
import { sseData } from "./sse.ts";
import { TranslationCancelled, type FetchFn, type Prompt, type TranslateResult, type TranslationJob } from "./types.ts";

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
		const headers = buildApiHeaders(conn, true);

		const payload = {
			model: conn.model,
			max_tokens: conn.maxTokens ?? 4096,
			stream: true,
			system: prompt.system,
			messages: [{ role: "user", content: prompt.user }],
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
				const detail = errorDetail(await res.text().catch(() => ""));
				throw new Error(`${conn.endpoint} 返回错误 ${res.status}${detail ? `: ${detail}` : ""}`);
			}

			if (res.body && (res.headers.get("content-type") ?? "").includes("text/event-stream")) {
				for await (const data of sseData(res.body)) {
					if (!data || data === "[DONE]") continue;
					let ev: any;
					try {
						ev = JSON.parse(data);
					} catch {
						continue;
					}
					if (ev.type === "error") {
						throw new Error(ev.error?.message ?? "Anthropic API stream error");
					}
					if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && typeof ev.delta.text === "string") {
						text += ev.delta.text;
						onText(ev.delta.text);
					}
					if (ev.type === "message_delta" && typeof ev.delta?.stop_reason === "string") {
						stopReason = ev.delta.stop_reason;
					}
				}
			} else {
				const json = await res.json();
				stopReason = json.stop_reason ?? null;
				const blocks = Array.isArray(json.content) ? json.content : [];
				text = blocks
					.flatMap((b: any) => (b?.type === "text" && typeof b.text === "string" ? [b.text] : []))
					.join("");
				if (text) onText(text);
			}
		} catch (err) {
			if (controller.signal.aborted) throw new TranslationCancelled();
			if (err instanceof TypeError) throw new Error(`无法连接 ${conn.endpoint}: ${err.message}`);
			throw err;
		}

		if (stopReason === "refusal") throw new Error("模型拒绝了本次翻译请求。");
		text = stripThinking(text).trim();
		if (!text) throw new Error("模型返回了空译文。");
		return { text, truncated: stopReason === "max_tokens" };
	})();

	return { result, cancel: () => controller.abort() };
}
