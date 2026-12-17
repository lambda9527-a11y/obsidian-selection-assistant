import { requestUrl } from "obsidian";

const corsBlockedOrigins = new Set<string>();
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

function abortError(): DOMException {
	return new DOMException("The operation was aborted.", "AbortError");
}

function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | null | undefined): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(abortError());
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(abortError());
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
	});
}

async function viaRequestUrl(url: string, init: RequestInit | undefined): Promise<Response> {
	if (init?.body != null && typeof init.body !== "string") {
		throw new TypeError("Unsupported request body for fallback request");
	}
	let res;
	try {
		res = await untilAborted(
			requestUrl({
				url,
				method: init?.method ?? "GET",
				headers: Object.fromEntries(new Headers(init?.headers).entries()),
				body: init?.body ?? undefined,
				throw: false,
			}),
			init?.signal,
		);
	} catch (err) {
		if (err instanceof DOMException && err.name === "AbortError") throw err;
		throw new TypeError(`Network request failed: ${err instanceof Error ? err.message : String(err)}`);
	}
	const body = NULL_BODY_STATUSES.has(res.status) ? null : res.arrayBuffer;
	return new Response(body, { status: res.status, headers: res.headers });
}

export async function corsSafeFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const url = input instanceof Request ? input.url : String(input);
	const origin = new URL(url).origin;
	if (corsBlockedOrigins.has(origin)) return viaRequestUrl(url, init);
	try {
		return await fetch(input, init);
	} catch (err) {
		if (!(err instanceof TypeError) || init?.signal?.aborted) throw err;
	}
	const res = await viaRequestUrl(url, init);
	// Only permanently cache as CORS-blocked when the server actually omits Access-Control-Allow-Origin.
	// Transient network drops on CORS-enabled origins (e.g. local proxy restarts) must not disable SSE streaming.
	if (!res.headers.get("access-control-allow-origin")) {
		corsBlockedOrigins.add(origin);
	}
	return res;
}
