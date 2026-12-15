import { buildApiHeaders, type Endpoint } from "./connection.ts";
import { errorDetail } from "./openai.ts";
import type { FetchFn } from "./types.ts";

const MAX_PAGES = 10;

function modelIds(json: any): string[] {
	let entries: unknown[] = [];
	if (Array.isArray(json?.data)) {
		entries = json.data;
	} else if (Array.isArray(json?.models)) {
		entries = json.models;
	}
	return entries.flatMap((entry: any) => {
		const id = typeof entry === "string" ? entry : (entry?.id ?? entry?.name ?? entry?.model);
		return typeof id === "string" && id.trim() ? [id.trim()] : [];
	});
}

export async function listModels(ep: Endpoint, fetchFn: FetchFn, signal?: AbortSignal): Promise<string[]> {
	const headers = buildApiHeaders(ep);
	const found = new Set<string>();
	let afterId: string | undefined;
	for (let page = 0; page < MAX_PAGES; page++) {
		let url: string;
		if (ep.format === "openai") {
			url = `${ep.endpoint}/models`;
		} else {
			const cursor = afterId ? `&after_id=${encodeURIComponent(afterId)}` : "";
			url = `${ep.endpoint}/v1/models?limit=1000${cursor}`;
		}
		let res: Response;
		try {
			res = await fetchFn(url, { method: "GET", headers, signal });
		} catch (err) {
			if (err instanceof TypeError) throw new Error(`无法连接 ${ep.endpoint}: ${err.message}`);
			throw err;
		}
		if (!res.ok) {
			const detail = errorDetail(await res.text().catch(() => ""));
			throw new Error(`模型列表请求失败 (${res.status})${detail ? `: ${detail}` : ""}`);
		}
		let json: any;
		try {
			json = await res.json();
		} catch {
			throw new Error(`${ep.endpoint} 返回的模型列表不是有效 JSON。`);
		}
		for (const id of modelIds(json)) found.add(id);
		if (ep.format !== "anthropic" || json?.has_more !== true || typeof json?.last_id !== "string" || json.last_id === afterId) break;
		afterId = json.last_id;
	}
	return [...found].sort((a, b) => a.localeCompare(b));
}
