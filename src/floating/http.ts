import http from "node:http";
import https from "node:https";
import { requestUrl } from "obsidian";
import type { RequestUrlParam } from "obsidian";
import { TranslationCancelled } from "./types.ts";

const corsBlockedOrigins = new Set<string>();

function extractUrl(input: RequestInfo | URL): string {
	if (typeof input === "string") {
		return input;
	}
	if (input instanceof URL) {
		return input.toString();
	}
	return input.url;
}

function tryGetOrigin(urlStr: string): string {
	try {
		return new URL(urlStr).origin;
	} catch {
		return "";
	}
}

function normalizeHeaders(headersInit: HeadersInit | undefined): Record<string, string> {
	const out: Record<string, string> = {};
	if (!headersInit) {
		return out;
	}
	if (headersInit instanceof Headers) {
		headersInit.forEach((value, key) => {
			out[key] = value;
		});
		return out;
	}
	if (Array.isArray(headersInit)) {
		for (const [key, value] of headersInit) {
			out[key] = value;
		}
		return out;
	}
	for (const [key, value] of Object.entries(headersInit)) {
		if (value !== undefined) {
			out[key] = value;
		}
	}
	return out;
}

function normalizeBody(body: BodyInit | null | undefined): string | ArrayBuffer | undefined {
	if (body === null || body === undefined) {
		return undefined;
	}
	if (typeof body === "string" || body instanceof ArrayBuffer) {
		return body;
	}
	if (ArrayBuffer.isView(body)) {
		const copy = new Uint8Array(body.byteLength);
		copy.set(new Uint8Array(body.buffer, body.byteOffset, body.byteLength));
		return copy.buffer;
	}
	return String(body);
}

function findHeaderIgnoreCase(
	headers: Record<string, string> | undefined,
	targetName: string,
): string | undefined {
	if (!headers) return undefined;
	const lower = targetName.toLowerCase();
	for (const [k, v] of Object.entries(headers)) {
		if (k.toLowerCase() === lower) {
			return v;
		}
	}
	return undefined;
}

async function verifyCorsPreflightBlocked(urlStr: string, method: string): Promise<boolean> {
	try {
		const nodePreflight = executeViaNodeHttp(urlStr, "OPTIONS", {
			headers: {
				Origin: "app://obsidian.md",
				"Access-Control-Request-Method": method,
			},
		});
		if (nodePreflight) {
			const res = await nodePreflight;
			const acao = res.headers.get("access-control-allow-origin")?.trim();
			return !(acao === "*" || acao === "app://obsidian.md");
		}

		const preflight = await requestUrl({
			url: urlStr,
			method: "OPTIONS",
			headers: {
				Origin: "app://obsidian.md",
				"Access-Control-Request-Method": method,
			},
			throw: false,
		});
		if (preflight.status >= 300 && preflight.status < 400) {
			throw new TypeError(`HTTP redirect (${preflight.status}) disallowed for credentialed API request`);
		}
		const acao = findHeaderIgnoreCase(preflight.headers, "access-control-allow-origin")?.trim();
		if (acao === "*" || acao === "app://obsidian.md") {
			// CORS preflight actually allowed this origin — the fetch TypeError occurred mid-request or on redirect,
			// so do NOT replay a mutating POST via requestUrl.
			return false;
		}
		return true;
	} catch (err) {
		if (err instanceof TypeError && /redirect/i.test(err.message)) {
			throw err;
		}
		return false;
	}
}

async function executeViaRequestUrl(
	urlStr: string,
	method: string,
	init?: RequestInit,
): Promise<Response> {
	const headers = normalizeHeaders(init?.headers);
	const contentType = findHeaderIgnoreCase(headers, "content-type");

	const param: RequestUrlParam = {
		url: urlStr,
		method,
		headers,
		throw: false,
	};
	if (contentType) {
		param.contentType = contentType;
	}
	const body = normalizeBody(init?.body);
	if (body !== undefined) {
		param.body = body;
	}

	const signal = init?.signal;
	const requestPromise = requestUrl(param);
	const res = await (signal
		? new Promise<Awaited<typeof requestPromise>>((resolve, reject) => {
				const onAbort = () => reject(new TranslationCancelled());
				if (signal.aborted) {
					onAbort();
					return;
				}
				signal.addEventListener("abort", onAbort, { once: true });
				requestPromise.then(
					(value) => {
						signal.removeEventListener("abort", onAbort);
						resolve(value);
					},
					(error) => {
						signal.removeEventListener("abort", onAbort);
						reject(error);
					},
				);
			})
		: requestPromise);

	if (res.status >= 300 && res.status < 400 && res.status !== 304) {
		throw new TypeError(`HTTP redirect (${res.status}) disallowed for credentialed API request`);
	}

	const nullBodyStatus = res.status === 204 || res.status === 205 || res.status === 304;
	return new Response(nullBodyStatus ? null : res.arrayBuffer, {
		status: res.status,
		headers: res.headers,
	});
}

function executeViaNodeHttp(
	urlStr: string,
	method: string,
	init?: RequestInit,
): Promise<Response> | null {
	if (typeof http?.request !== "function" || typeof https?.request !== "function") {
		return null;
	}
	let parsedUrl: URL;
	try {
		parsedUrl = new URL(urlStr);
	} catch {
		return null;
	}
	if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
		return null;
	}

	const headers = normalizeHeaders(init?.headers);
	const body = normalizeBody(init?.body);
	const signal = init?.signal;
	const transport = parsedUrl.protocol === "https:" ? https : http;

	return new Promise<Response>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new TranslationCancelled());
			return;
		}

		let settled = false;
		const req = transport.request(
			parsedUrl,
			{
				method,
				headers,
			},
			(incoming) => {
				const status = incoming.statusCode ?? 500;
				// Node http/https never auto-follows redirects; reject 3xx immediately before reading body.
				if (status >= 300 && status < 400 && status !== 304) {
					incoming.resume();
					incoming.destroy();
					settled = true;
					cleanupAbort();
					reject(
						new TypeError(
							`HTTP redirect (${status}) disallowed for credentialed API request`,
						),
					);
					return;
				}

				const responseHeaders = new Headers();
				for (const [k, v] of Object.entries(incoming.headers)) {
					if (Array.isArray(v)) {
						for (const item of v) responseHeaders.append(k, item);
					} else if (typeof v === "string") {
						responseHeaders.set(k, v);
					}
				}

				const nullBodyStatus = status === 204 || status === 205 || status === 304;
				if (nullBodyStatus) {
					incoming.resume();
					settled = true;
					cleanupAbort();
					resolve(new Response(null, { status, headers: responseHeaders }));
					return;
				}

				const stream = new ReadableStream<Uint8Array>({
					start(controller) {
						let closed = false;
						incoming.on("data", (chunk: Buffer | Uint8Array) => {
							if (closed) return;
							controller.enqueue(
								chunk instanceof Uint8Array
									? new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength)
									: new Uint8Array(chunk),
							);
						});
						incoming.on("end", () => {
							if (closed) return;
							closed = true;
							cleanupAbort();
							controller.close();
						});
						incoming.on("error", (err) => {
							if (closed) return;
							closed = true;
							cleanupAbort();
							controller.error(signal?.aborted ? new TranslationCancelled() : err);
						});
					},
					cancel() {
						cleanupAbort();
						incoming.destroy();
					},
				});

				settled = true;
				resolve(new Response(stream, { status, headers: responseHeaders }));
			},
		);

		const onAbort = () => {
			req.destroy();
			if (!settled) {
				settled = true;
				reject(new TranslationCancelled());
			}
		};
		const cleanupAbort = () => {
			signal?.removeEventListener("abort", onAbort);
		};
		signal?.addEventListener("abort", onAbort, { once: true });

		req.on("error", (err) => {
			cleanupAbort();
			if (!settled) {
				settled = true;
				reject(signal?.aborted ? new TranslationCancelled() : err);
			}
		});

		if (body !== undefined) {
			if (typeof body === "string") {
				req.write(body);
			} else {
				req.write(Buffer.from(body));
			}
		}
		req.end();
	});
}

async function executeCorsBypassFetch(
	urlStr: string,
	method: string,
	init?: RequestInit,
): Promise<Response> {
	const nodeAttempt = executeViaNodeHttp(urlStr, method, init);
	if (nodeAttempt) {
		return nodeAttempt;
	}
	return executeViaRequestUrl(urlStr, method, init);
}

export async function corsSafeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const urlStr = extractUrl(input);
	const origin = tryGetOrigin(urlStr);
	const method = init?.method ?? (input instanceof Request ? input.method : "GET");

	if (origin && corsBlockedOrigins.has(origin)) {
		return executeCorsBypassFetch(urlStr, method, init);
	}

	try {
		const res = await fetch(input, {
			...init,
			redirect: "error",
		});
		if (res.redirected || (res.status >= 300 && res.status < 400 && res.status !== 304)) {
			throw new TypeError(`HTTP redirect (${res.status}) disallowed for credentialed API request`);
		}
		return res;
	} catch (err) {
		if (init?.signal?.aborted) {
			throw new TranslationCancelled();
		}
		if (!(err instanceof TypeError) || /redirect/i.test(err.message)) {
			throw err;
		}

		const isCorsBlock = await verifyCorsPreflightBlocked(urlStr, method);
		if (!isCorsBlock) {
			throw err;
		}
		if (origin) {
			corsBlockedOrigins.add(origin);
		}
		return executeCorsBypassFetch(urlStr, method, init);
	}
}
