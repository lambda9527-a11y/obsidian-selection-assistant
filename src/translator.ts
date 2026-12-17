import { translateWithAnthropic } from "./anthropic.ts";
import type { Connection } from "./connection.ts";
import type { Detection } from "./detect.ts";
import { corsSafeFetch } from "./http.ts";
import type { Language } from "./languages.ts";
import { translateWithOpenAI } from "./openai.ts";
import {
	buildImageTranslationPrompt,
	buildSelectionExplainPrompt,
	buildSelectionPromptOptimizationPrompt,
	buildSelectionSummaryPrompt,
	buildSelectionTranslationPrompt,
} from "./prompt.ts";
import type { ActiveSkillInstruction, CardActionMode, FetchFn, ImageInput, Prompt, TranslationJob } from "./types.ts";

export interface SelectionTranslateRequest {
	text: string;
	source: Detection;
	target: Language;
	mode?: CardActionMode;
	wordDictionaryCard?: boolean;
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
	} else if (mode === "explain") {
		prompt = buildSelectionExplainPrompt(req.text, req.source, req.target);
	} else {
		prompt = buildSelectionTranslationPrompt(req.text, req.source, req.target, {
			customPrompt: req.customPrompt,
			skills: req.skills,
			wordDictionaryCard: req.wordDictionaryCard,
		});
	}
	const fetchFn = req.fetchFn ?? corsSafeFetch;
	return conn.format === "openai"
		? translateWithOpenAI(conn, prompt, req.onText, fetchFn, req.onReasoning)
		: translateWithAnthropic(conn, prompt, req.onText, fetchFn);
}

export interface ImageTranslateRequest {
	image: ImageInput;
	primary: Language;
	secondary: Language;
	explicitTarget?: Language;
	customPrompt?: string;
	skills?: readonly ActiveSkillInstruction[];
	onText: (delta: string) => void;
	onReasoning?: (delta: string) => void;
	fetchFn?: FetchFn;
}

export function startImageTranslation(conn: Connection, req: ImageTranslateRequest): TranslationJob {
	const prompt = buildImageTranslationPrompt(req.primary, req.secondary, {
		explicitTarget: req.explicitTarget,
		customPrompt: req.customPrompt,
		skills: req.skills,
		image: req.image,
	});
	const fetchFn = req.fetchFn ?? corsSafeFetch;
	return conn.format === "openai"
		? translateWithOpenAI(conn, prompt, req.onText, fetchFn, req.onReasoning)
		: translateWithAnthropic(conn, prompt, req.onText, fetchFn);
}
