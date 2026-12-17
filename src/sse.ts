function createAbortError(): DOMException {
	return new DOMException("The operation was aborted.", "AbortError");
}

/** Race any promise against an optional AbortSignal so hung reads reject immediately on cancel. */
export function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal | null): Promise<T> {
	if (!signal) return promise;
	if (signal.aborted) return Promise.reject(createAbortError());
	return new Promise<T>((resolve, reject) => {
		const onAbort = () => reject(createAbortError());
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(val) => {
				signal.removeEventListener("abort", onAbort);
				resolve(val);
			},
			(err: unknown) => {
				signal.removeEventListener("abort", onAbort);
				reject(err instanceof Error ? err : new Error(String(err)));
			},
		);
	});
}

function readWithAbort(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	signal?: AbortSignal | null,
): Promise<ReadableStreamReadResult<Uint8Array>> {
	if (!signal) return reader.read();
	if (signal.aborted) return Promise.reject(createAbortError());
	return new Promise<ReadableStreamReadResult<Uint8Array>>((resolve, reject) => {
		const onAbort = () => {
			reject(createAbortError());
			try {
				void reader.cancel().catch(() => {});
			} catch {
				// ignore cancel errors on already-closed streams
			}
		};
		signal.addEventListener("abort", onAbort, { once: true });
		reader.read().then(
			(res) => {
				signal.removeEventListener("abort", onAbort);
				resolve(res);
			},
			(err: unknown) => {
				signal.removeEventListener("abort", onAbort);
				reject(err instanceof Error ? err : new Error(String(err)));
			},
		);
	});
}

/** Yield the payload of each `data:` line from a Server-Sent Events response stream. */
export async function* sseData(body: ReadableStream<Uint8Array>, signal?: AbortSignal | null): AsyncGenerator<string> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	let finished = false;
	try {
		for (;;) {
			const { done, value } = await readWithAbort(reader, signal);
			if (done) finished = true;
			buffer += decoder.decode(value, { stream: !done });
			const lines = buffer.split(/\r?\n/);
			buffer = done ? "" : (lines.pop() ?? "");
			for (const line of lines) {
				if (line.startsWith("data:")) yield line.slice(5).trim();
			}
			if (done) return;
		}
	} finally {
		if (!finished) {
			try {
				void reader.cancel().catch(() => {});
			} catch {
				// ignore
			}
		}
		try {
			reader.releaseLock();
		} catch {
			// ignore if reader still has an unsettled read after cancel
		}
	}
}
