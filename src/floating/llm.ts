import { buildApiHeaders } from "./connection.ts";
import type { Connection } from "./connection.ts";
import { raceWithAbort, sseData } from "./sse.ts";
import { ApiError, TranslationCancelled } from "./types.ts";
import type { ApiErrorKind, ChatMessage, FetchFn, StreamJob, StreamJobResult } from "./types.ts";

const THINK_OPEN = "<think>";
const THINK_CLOSE = "</think>";

export function stripThinking(text: string): string {
	return text
		.replace(/<think>[\s\S]*?<\/think>/gi, "")
		.replace(/<think>[\s\S]*$/gi, "")
		.trim();
}

function mapStatusToErrorKind(status: number): ApiErrorKind {
	if (status === 401 || status === 403) return "auth";
	if (status === 404) return "not_found";
	if (status === 429) return "rate_limit";
	if (status === 400 || status === 422) return "bad_request";
	if (status >= 500 && status <= 599) return "server";
	return "unknown";
}

function extractErrorMessage(rawBody: string, status: number): string {
	const trimmed = rawBody.trim();
	if (trimmed) {
		try {
			const parsed = JSON.parse(trimmed) as {
				error?: { message?: string } | string;
				message?: string;
			};
			if (typeof parsed.error === "string" && parsed.error) {
				return parsed.error;
			}
			if (parsed.error && typeof parsed.error === "object" && parsed.error.message) {
				return parsed.error.message;
			}
			if (parsed.message) {
				return parsed.message;
			}
		} catch {
			return trimmed.slice(0, 300);
		}
	}
	return `HTTP ${status}`;
}

function isUnsupportedReasoningParamError(status: number, bodyText: string): boolean {
	if (status !== 400) {
		return false;
	}
	return /reasoning_effort|reasoning|unsupported|unknown|unrecognized|extra_forbidden|not supported/i.test(
		bodyText,
	);
}

class ThinkStreamFilter {
	private inThink = false;
	private pending = "";
	private hasEmittedVisible = false;
	private readonly onDelta: (delta: string) => void;
	private readonly onReasoning?: (delta: string) => void;

	constructor(onDelta: (delta: string) => void, onReasoning?: (delta: string) => void) {
		this.onDelta = onDelta;
		this.onReasoning = onReasoning;
	}

	private emitVisible(chunk: string): void {
		if (!chunk) return;
		const out = this.hasEmittedVisible ? chunk : chunk.replace(/^\s+/, "");
		if (!out) return;
		this.hasEmittedVisible = true;
		this.onDelta(out);
	}

	push(chunk: string): void {
		if (!chunk) return;
		this.pending += chunk;

		while (this.pending.length > 0) {
			const lower = this.pending.toLowerCase();
			if (!this.inThink) {
				const openIdx = lower.indexOf(THINK_OPEN);
				if (openIdx !== -1) {
					this.emitVisible(this.pending.slice(0, openIdx));
					this.inThink = true;
					this.pending = this.pending.slice(openIdx + THINK_OPEN.length);
					continue;
				}
				const ltIdx = this.pending.lastIndexOf("<");
				if (ltIdx !== -1 && this.pending.length - ltIdx < THINK_OPEN.length) {
					this.emitVisible(this.pending.slice(0, ltIdx));
					this.pending = this.pending.slice(ltIdx);
				} else {
					this.emitVisible(this.pending);
					this.pending = "";
				}
				break;
			}

			const closeIdx = lower.indexOf(THINK_CLOSE);
			if (closeIdx !== -1) {
				const thought = this.pending.slice(0, closeIdx);
				if (thought) {
					this.onReasoning?.(thought);
				}
				this.inThink = false;
				this.pending = this.pending.slice(closeIdx + THINK_CLOSE.length);
				continue;
			}
			const ltIdx = this.pending.lastIndexOf("<");
			if (ltIdx !== -1 && this.pending.length - ltIdx < THINK_CLOSE.length) {
				const thought = this.pending.slice(0, ltIdx);
				if (thought) {
					this.onReasoning?.(thought);
				}
				this.pending = this.pending.slice(ltIdx);
			} else {
				this.onReasoning?.(this.pending);
				this.pending = "";
			}
			break;
		}
	}

	flush(): void {
		if (!this.pending) return;
		if (this.inThink) {
			this.onReasoning?.(this.pending);
		} else {
			this.emitVisible(this.pending);
		}
		this.pending = "";
	}
}

async function performFetch(
	fetchFn: FetchFn,
	url: string,
	init: RequestInit,
	signal: AbortSignal,
): Promise<Response> {
	try {
		const res = await raceWithAbort(
			fetchFn(url, {
				...init,
				redirect: "error",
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
		const message = err instanceof Error ? err.message : String(err);
		throw new ApiError(`Network request failed: ${message}`, "network");
	}
}

async function runOpenAiCompletion(
	conn: Connection,
	messages: ChatMessage[],
	signal: AbortSignal,
	fetchFn: FetchFn,
	onDelta: (delta: string) => void,
	onReasoning?: (delta: string) => void,
): Promise<StreamJobResult> {
	const url = `${conn.endpoint}/chat/completions`;
	const headers = buildApiHeaders(conn, true);

	const payload: Record<string, unknown> = {
		model: conn.model,
		messages,
		stream: true,
	};
	if (conn.maxTokens && conn.maxTokens > 0) {
		payload.max_tokens = conn.maxTokens;
	}
	if (conn.reasoningEffort) {
		payload.reasoning_effort = conn.reasoningEffort;
	}

	let response = await performFetch(
		fetchFn,
		url,
		{
			method: "POST",
			headers,
			body: JSON.stringify(payload),
			signal,
		},
		signal,
	);

	if (!response.ok && payload.reasoning_effort !== undefined) {
		const errBody = await raceWithAbort(response.text(), signal);
		if (isUnsupportedReasoningParamError(response.status, errBody)) {
			delete payload.reasoning_effort;
			response = await performFetch(
				fetchFn,
				url,
				{
					method: "POST",
					headers,
					body: JSON.stringify(payload),
					signal,
				},
				signal,
			);
		} else {
			throw new ApiError(
				extractErrorMessage(errBody, response.status),
				mapStatusToErrorKind(response.status),
				response.status,
			);
		}
	}

	if (!response.ok) {
		const errBody = await raceWithAbort(response.text(), signal);
		throw new ApiError(
			extractErrorMessage(errBody, response.status),
			mapStatusToErrorKind(response.status),
			response.status,
		);
	}

	const filter = new ThinkStreamFilter(onDelta, onReasoning);
	let rawText = "";
	let truncated = false;

	const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
	if (!response.body || contentType.includes("application/json")) {
		const jsonText = await raceWithAbort(response.text(), signal);
		let parsed: {
			choices?: Array<{
				message?: { content?: string; reasoning_content?: string; reasoning?: string };
				finish_reason?: string | null;
			}>;
			error?: { message?: string };
		};
		try {
			parsed = JSON.parse(jsonText) as typeof parsed;
		} catch {
			throw new ApiError("Invalid JSON response from OpenAI endpoint", "stream");
		}
		if (parsed.error?.message) {
			throw new ApiError(parsed.error.message, "unknown");
		}
		const choice = parsed.choices?.[0];
		const reasoning = choice?.message?.reasoning_content ?? choice?.message?.reasoning;
		if (reasoning) {
			onReasoning?.(reasoning);
		}
		const content = choice?.message?.content ?? "";
		if (choice?.finish_reason === "content_filter") {
			throw new ApiError("Response blocked by content filter", "content_filter");
		}
		truncated = choice?.finish_reason === "length";
		rawText = content;
		filter.push(content);
		filter.flush();
	} else {
		let sawCompletionMarker = false;
		for await (const data of sseData(response.body, signal)) {
			if (data === "[DONE]") {
				sawCompletionMarker = true;
				break;
			}
			let parsed: {
				choices?: Array<{
					delta?: { content?: string; reasoning_content?: string; reasoning?: string };
					finish_reason?: string | null;
				}>;
				error?: { message?: string };
			};
			try {
				parsed = JSON.parse(data) as typeof parsed;
			} catch {
				continue;
			}
			if (parsed.error?.message) {
				throw new ApiError(parsed.error.message, "stream");
			}
			const choice = parsed.choices?.[0];
			if (!choice) {
				continue;
			}
			const reasoningDelta = choice.delta?.reasoning_content ?? choice.delta?.reasoning;
			if (reasoningDelta) {
				onReasoning?.(reasoningDelta);
			}
			const contentDelta = choice.delta?.content;
			if (contentDelta) {
				rawText += contentDelta;
				filter.push(contentDelta);
			}
			if (choice.finish_reason === "content_filter") {
				throw new ApiError("Response blocked by content filter", "content_filter");
			}
			if (choice.finish_reason !== undefined && choice.finish_reason !== null && choice.finish_reason !== "") {
				sawCompletionMarker = true;
				if (choice.finish_reason === "length") {
					truncated = true;
				}
			}
		}
		filter.flush();
		if (!sawCompletionMarker) {
			throw new ApiError("Stream closed prematurely before completion marker", "stream");
		}
	}

	const cleaned = stripThinking(rawText);
	if (!cleaned) {
		throw new ApiError("Model returned an empty response", "empty");
	}
	return { text: cleaned, truncated };
}

async function runAnthropicCompletion(
	conn: Connection,
	messages: ChatMessage[],
	signal: AbortSignal,
	fetchFn: FetchFn,
	onDelta: (delta: string) => void,
	onReasoning?: (delta: string) => void,
): Promise<StreamJobResult> {
	const url = `${conn.endpoint}/v1/messages`;
	const headers = buildApiHeaders(conn, true);

	const systemParts: string[] = [];
	const anthropicMessages: Array<{ role: "user" | "assistant"; content: string }> = [];
	for (const msg of messages) {
		if (msg.role === "system") {
			if (msg.content.trim()) {
				systemParts.push(msg.content);
			}
		} else {
			anthropicMessages.push({ role: msg.role, content: msg.content });
		}
	}

	const payload: Record<string, unknown> = {
		model: conn.model,
		messages: anthropicMessages,
		max_tokens: conn.maxTokens && conn.maxTokens > 0 ? conn.maxTokens : 4096,
		stream: true,
	};
	if (systemParts.length > 0) {
		payload.system = systemParts.join("\n\n");
	}

	const response = await performFetch(
		fetchFn,
		url,
		{
			method: "POST",
			headers,
			body: JSON.stringify(payload),
			signal,
		},
		signal,
	);

	if (!response.ok) {
		const errBody = await raceWithAbort(response.text(), signal);
		throw new ApiError(
			extractErrorMessage(errBody, response.status),
			mapStatusToErrorKind(response.status),
			response.status,
		);
	}

	let rawText = "";
	let truncated = false;

	const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
	if (!response.body || contentType.includes("application/json")) {
		const jsonText = await raceWithAbort(response.text(), signal);
		let parsed: {
			content?: Array<{ type?: string; text?: string; thinking?: string }>;
			stop_reason?: string | null;
			error?: { message?: string };
		};
		try {
			parsed = JSON.parse(jsonText) as typeof parsed;
		} catch {
			throw new ApiError("Invalid JSON response from Anthropic endpoint", "stream");
		}
		if (parsed.error?.message) {
			throw new ApiError(parsed.error.message, "unknown");
		}
		for (const block of parsed.content ?? []) {
			if (block.type === "thinking" && block.thinking) {
				onReasoning?.(block.thinking);
			} else if (block.type === "text" && block.text) {
				rawText += block.text;
				onDelta(block.text);
			}
		}
		if (parsed.stop_reason === "refusal") {
			throw new ApiError("Response refused by content filter", "content_filter");
		}
		truncated = parsed.stop_reason === "max_tokens";
	} else {
		let sawCompletionMarker = false;
		for await (const data of sseData(response.body, signal)) {
			if (data === "[DONE]") {
				sawCompletionMarker = true;
				break;
			}
			let event: {
				type?: string;
				delta?: {
					type?: string;
					text?: string;
					thinking?: string;
					stop_reason?: string | null;
				};
				error?: { message?: string };
			};
			try {
				event = JSON.parse(data) as typeof event;
			} catch {
				continue;
			}
			if (event.type === "error" || event.error?.message) {
				throw new ApiError(event.error?.message ?? "Anthropic stream error", "stream");
			}
			if (event.type === "message_stop") {
				sawCompletionMarker = true;
			} else if (event.type === "content_block_delta" && event.delta) {
				if (event.delta.type === "text_delta" && typeof event.delta.text === "string") {
					rawText += event.delta.text;
					onDelta(event.delta.text);
				} else if (
					event.delta.type === "thinking_delta" &&
					typeof event.delta.thinking === "string"
				) {
					onReasoning?.(event.delta.thinking);
				}
			} else if (event.type === "message_delta" && event.delta) {
				if (event.delta.stop_reason === "refusal") {
					throw new ApiError("Response refused by content filter", "content_filter");
				}
				if (
					event.delta.stop_reason !== undefined &&
					event.delta.stop_reason !== null &&
					event.delta.stop_reason !== ""
				) {
					sawCompletionMarker = true;
					if (event.delta.stop_reason === "max_tokens") {
						truncated = true;
					}
				}
			}
		}
		if (!sawCompletionMarker) {
			throw new ApiError("Anthropic stream closed prematurely before completion marker", "stream");
		}
	}

	const cleaned = stripThinking(rawText);
	if (!cleaned) {
		throw new ApiError("Model returned an empty response", "empty");
	}
	return { text: cleaned, truncated };
}

export function streamCompletion(
	conn: Connection,
	messages: ChatMessage[],
	onDelta: (delta: string) => void,
	fetchFn: FetchFn = globalThis.fetch,
	onReasoning?: (delta: string) => void,
): StreamJob {
	const controller = new AbortController();

	const result =
		conn.format === "anthropic"
			? runAnthropicCompletion(conn, messages, controller.signal, fetchFn, onDelta, onReasoning)
			: runOpenAiCompletion(conn, messages, controller.signal, fetchFn, onDelta, onReasoning);

	return {
		result,
		cancel: () => controller.abort(new TranslationCancelled()),
	};
}
