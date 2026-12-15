/** Yield the payload of each `data:` line from a Server-Sent Events response stream. */
export async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
	const reader = body.getReader();
	const decoder = new TextDecoder();
	let buffer = "";
	for (;;) {
		const { done, value } = await reader.read();
		buffer += decoder.decode(value, { stream: !done });
		const lines = buffer.split(/\r?\n/);
		buffer = done ? "" : (lines.pop() ?? "");
		for (const line of lines) {
			if (line.startsWith("data:")) yield line.slice(5).trim();
		}
		if (done) return;
	}
}
