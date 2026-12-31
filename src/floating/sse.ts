import { ApiError, TranslationCancelled } from "./types.ts";

function abortErrorFromSignal(signal: AbortSignal): Error {
	if (signal.reason instanceof ApiError || signal.reason instanceof TranslationCancelled) {
		return signal.reason;
	}
	return new TranslationCancelled();
}

export function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
	if (signal.aborted) {
		return Promise.reject(abortErrorFromSignal(signal));
	}

	return new Promise<T>((resolve, reject) => {
		const onAbort = () => {
			reject(abortErrorFromSignal(signal));
		};
		signal.addEventListener("abort", onAbort, { once: true });
		promise.then(
			(value) => {
				signal.removeEventListener("abort", onAbort);
				resolve(value);
			},
			(err) => {
				signal.removeEventListener("abort", onAbort);
				reject(err);
			},
		);
	});
}

async function readWithIdleTimeout(
	reader: ReadableStreamDefaultReader<Uint8Array>,
	signal: AbortSignal,
	idleTimeoutMs: number,
): Promise<ReadableStreamReadResult<Uint8Array>> {
	if (idleTimeoutMs <= 0) {
		return raceWithAbort(reader.read(), signal);
	}

	let timer: ReturnType<typeof setTimeout> | undefined;
	const timeoutPromise = new Promise<never>((_resolve, reject) => {
		timer = setTimeout(() => {
			// Reject BEFORE cancelling the reader so reader.read() cannot win Promise.race with { done: true }.
			reject(new ApiError(`Stream idle timeout after ${idleTimeoutMs}ms`, "timeout"));
			void reader.cancel().catch(() => {});
		}, idleTimeoutMs);
	});

	try {
		return await raceWithAbort(Promise.race([reader.read(), timeoutPromise]), signal);
	} finally {
		if (timer !== undefined) {
			clearTimeout(timer);
		}
	}
}

export async function* sseData(
	body: ReadableStream<Uint8Array>,
	signal: AbortSignal,
	idleTimeoutMs = 45_000,
): AsyncGenerator<string> {
	const reader = body.getReader();
	const decoder = new TextDecoder("utf-8");
	let buffer = "";
	let dataLines: string[] = [];

	const processLine = (rawLine: string): string | null => {
		const line = rawLine.endsWith("\r") ? rawLine.slice(0, -1) : rawLine;
		if (line === "") {
			if (dataLines.length === 0) {
				return null;
			}
			const payload = dataLines.join("\n");
			dataLines = [];
			return payload;
		}
		if (line.startsWith(":")) {
			return null;
		}
		if (line.startsWith("data:")) {
			const rest = line.slice(5);
			dataLines.push(rest.startsWith(" ") ? rest.slice(1) : rest);
		}
		return null;
	};

	try {
		while (true) {
			const { done, value } = await readWithIdleTimeout(reader, signal, idleTimeoutMs);
			if (done) {
				break;
			}
			buffer += decoder.decode(value, { stream: true });
			let newlineIdx = buffer.indexOf("\n");
			while (newlineIdx !== -1) {
				const line = buffer.slice(0, newlineIdx);
				buffer = buffer.slice(newlineIdx + 1);
				const payload = processLine(line);
				if (payload !== null) {
					yield payload;
				}
				newlineIdx = buffer.indexOf("\n");
			}
		}

		buffer += decoder.decode();
		if (buffer.length > 0) {
			const trailing = buffer.split(/\r\n|\n|\r/);
			for (const line of trailing) {
				const payload = processLine(line);
				if (payload !== null) {
					yield payload;
				}
			}
		}
		if (dataLines.length > 0) {
			yield dataLines.join("\n");
		}
	} finally {
		reader.cancel().catch(() => {});
		reader.releaseLock();
	}
}
