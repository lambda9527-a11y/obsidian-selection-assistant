import { translateWithAnthropic } from "./anthropic.ts";
import type { Connection } from "./connection.ts";
import type { Detection } from "./detect.ts";
import { corsSafeFetch } from "./http.ts";
import type { Language } from "./languages.ts";
import { translateWithOpenAI } from "./openai.ts";
import {
	buildSelectionPromptOptimizationPrompt,
	buildSelectionSummaryPrompt,
	buildSelectionTranslationPrompt,
} from "./prompt.ts";
import type { ActiveSkillInstruction, CardActionMode, FetchFn, Prompt, TranslationJob } from "./types.ts";

export interface SelectionTranslateRequest {
	text: string;
	source: Detection;
	target: Language;
	mode?: CardActionMode;
	customPrompt?: string;
	skills?: readonly ActiveSkillInstruction[];
	onText: (delta: string) => void;
	onReasoning?: (delta: string) => void;
	fetchFn?: FetchFn;
}

export function startSelectionTranslation(conn: Connection, req: SelectionTranslateRequest): TranslationJob {
	const mode: CardActionMode = req.mode ?? "translate";
	let prompt: Prompt;
	if (mode === "summary") {
		prompt = buildSelectionSummaryPrompt(req.text, req.source, req.target);
	} else if (mode === "optimize_prompt") {
		prompt = buildSelectionPromptOptimizationPrompt(req.text, req.source);
	} else {
		prompt = buildSelectionTranslationPrompt(req.text, req.source, req.target, {
			customPrompt: req.customPrompt,
			skills: req.skills,
		});
	}
	const fetchFn = req.fetchFn ?? corsSafeFetch;
	return conn.format === "openai"
		? translateWithOpenAI(conn, prompt, req.onText, fetchFn, req.onReasoning)
		: translateWithAnthropic(conn, prompt, req.onText, fetchFn);
}
