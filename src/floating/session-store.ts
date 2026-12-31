import { ConfigError as MainConfigError } from "../connection.ts";
import {
	ApiError as MainApiError,
	TranslationCancelled as MainTranslationCancelled,
	type ActiveSkillInstruction,
	type CardActionMode,
	type ImageInput,
	type TranslationJob,
} from "../types.ts";
import { resolveConnection } from "./connection.ts";
import type { ApiKeys } from "./connection.ts";
import {
	classifySourceKind,
	computeContentHash,
	computeDedupKey,
	detectLanguage,
	formatSkippedSourceMarkdown,
	shouldSkipAutoTranslation,
} from "./detect.ts";
import { resolveTargetLanguage } from "./languages.ts";
import { streamCompletion } from "./llm.ts";
import { buildFloatingActionMessages } from "./prompt.ts";
import { evaluateClipboardSecretGuard } from "./secret-guard.ts";
import { ApiError, ConfigError, TranslationCancelled } from "./types.ts";
import type {
	ClipboardSnapshot,
	FetchFn,
	FloatingCompanionSettings,
	FloatingSession,
	SecretGuardVerdict,
	SessionSurface,
	StreamJob,
	WindowPriorityCategory,
} from "./types.ts";

export interface RouteDecision {
	action: "spawn" | "reuse" | "focus" | "toggle-close" | "cap-blocked";
	session: FloatingSession | null;
}

export function isFloatingTranslationPaused(settings: FloatingCompanionSettings): boolean {
	return (settings as { enabled?: boolean }).enabled === false;
}

export type VisionStreamRunner = (opts: {
	image: ImageInput;
	explicitTargetCode?: string;
	onDelta: (delta: string) => void;
	onReasoning: (delta: string) => void;
	fetchFn?: FetchFn;
}) => { model: string; job: TranslationJob };

export class FloatingSessionStore {
	private readonly sessions = new Map<string, FloatingSession>();
	private readonly activeJobs = new Map<string, StreamJob>();
	private readonly listeners = new Set<(changedSessionId: string | null) => void>();
	private readonly onActiveStreamCountChange?: (activeCount: number) => void;
	private readonly defaultFetchFn?: FetchFn;
	private readonly getActiveSkills?: () => readonly ActiveSkillInstruction[];
	private readonly runVisionStream?: VisionStreamRunner;
	private triggerLocked = false;
	private sessionSeq = 0;

	constructor(opts?: {
		onActiveStreamCountChange?: (activeCount: number) => void;
		defaultFetchFn?: FetchFn;
		getActiveSkills?: () => readonly ActiveSkillInstruction[];
		runVisionStream?: VisionStreamRunner;
	}) {
		this.onActiveStreamCountChange = opts?.onActiveStreamCountChange;
		this.defaultFetchFn = opts?.defaultFetchFn;
		this.getActiveSkills = opts?.getActiveSkills;
		this.runVisionStream = opts?.runVisionStream;
	}

	subscribe(listener: (changedSessionId: string | null) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
		};
	}

	private notify(changedSessionId: string | null): void {
		for (const listener of this.listeners) {
			listener(changedSessionId);
		}
	}

	private notifyActiveStreamCount(): void {
		this.onActiveStreamCountChange?.(this.activeJobs.size);
	}

	acquireTriggerLock(): boolean {
		if (this.triggerLocked) {
			return false;
		}
		this.triggerLocked = true;
		return true;
	}

	releaseTriggerLock(): void {
		this.triggerLocked = false;
	}

	hasActiveStreams(): boolean {
		if (this.activeJobs.size > 0) {
			return true;
		}
		for (const session of this.sessions.values()) {
			if (session.status === "streaming") {
				return true;
			}
		}
		return false;
	}

	getSession(sessionId: string): FloatingSession | undefined {
		return this.sessions.get(sessionId);
	}

	getAllSessions(): FloatingSession[] {
		return Array.from(this.sessions.values());
	}

	getSessionsBySurface(surface: SessionSurface): FloatingSession[] {
		return Array.from(this.sessions.values()).filter((s) => s.surface === surface);
	}

	buildSnapshot(
		rawText: string,
		settings: FloatingCompanionSettings,
		clipboardExcludedByOs = false,
		hasRichFormat = false,
	): { snapshot: ClipboardSnapshot; guard: SecretGuardVerdict } {
		const detectedLang = detectLanguage(rawText);
		const kind = classifySourceKind(rawText, settings.wordDictionaryCardEnabled);
		const targetLang = resolveTargetLanguage(
			detectedLang,
			settings.primaryTargetLanguage,
			settings.secondaryTargetLanguage,
		);
		const contentHash = computeContentHash(rawText);

		const snapshot: ClipboardSnapshot = {
			rawText,
			contentHash,
			kind,
			detectedLang,
			targetLang,
			clipboardExcludedByOs,
			hasRichFormat,
		};

		const guard = evaluateClipboardSecretGuard(rawText, {
			enabled: settings.secretGuardEnabled,
			clipboardExcludedByOs,
			hasRichFormat,
		});

		return { snapshot, guard };
	}

	classifyPriority(
		session: FloatingSession,
		incomingDedupKey: string | null,
	): WindowPriorityCategory {
		if (session.isIncognito) {
			return "INCOGNITO";
		}
		if (session.isPinned) {
			return "PINNED";
		}
		if (session.status === "streaming") {
			return "STREAMING";
		}
		if (session.hasDraftOverride && session.inputDraft.trim() !== session.sourceText.trim()) {
			return "ACTIVE_DRAFT";
		}
		if (incomingDedupKey !== null && session.dedupKey === incomingDedupKey) {
			return "MATCHING_DEDUP";
		}
		return "REUSABLE_IDLE";
	}

	routeIncomingTrigger(opts: {
		snapshot: ClipboardSnapshot | null;
		guard: SecretGuardVerdict | null;
		settings: FloatingCompanionSettings;
		forceNew: boolean;
		incognito: boolean;
		focusedSessionId: string | null;
	}): RouteDecision {
		const sessions = this.getSessionsBySurface("floating");
		const hasText = Boolean(opts.snapshot && opts.snapshot.rawText.trim().length > 0);
		const incomingDedupKey =
			opts.snapshot && hasText
				? computeDedupKey(
						opts.snapshot.kind,
						opts.snapshot.targetLang,
						opts.snapshot.contentHash,
					)
				: null;

		// 1. Pressing Alt+A while a desktop floating card has focus ALWAYS toggle-closes that card
		// (unless forceNew / incognito was explicitly requested via Alt+Shift+N / Alt+Shift+I).
		if (!opts.forceNew && !opts.incognito && opts.focusedSessionId) {
			const focused = this.sessions.get(opts.focusedSessionId);
			if (focused && focused.surface === "floating") {
				return { action: "toggle-close", session: focused };
			}
		}

		if (
			opts.forceNew ||
			opts.incognito ||
			opts.settings.windowAllocationPolicy === "always-new"
		) {
			if (!opts.forceNew && sessions.length >= opts.settings.maxConcurrentWindows) {
				const latest = [...sessions].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0] ?? null;
				return { action: "cap-blocked", session: latest };
			}
			return { action: "spawn", session: null };
		}

		// 2. When triggered from another app with unchanged clipboard (or empty clipboard),
		// toggle-close an unpinned floating card already showing that content (Doubao Alt+A toggle behavior),
		// or focus a pinned card if the matching card was explicitly pinned.
		if (incomingDedupKey !== null) {
			const matching = sessions.find(
				(session) => !session.isIncognito && session.dedupKey === incomingDedupKey,
			);
			if (matching) {
				if (!matching.isPinned) {
					return { action: "toggle-close", session: matching };
				}
				return { action: "focus", session: matching };
			}
		} else if (!hasText && !opts.guard?.blocked && sessions.length > 0) {
			const unpinned = [...sessions]
				.filter((s) => !s.isPinned && !s.isIncognito)
				.sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
			if (unpinned) {
				return { action: "toggle-close", session: unpinned };
			}
		}

		const reusableCandidates = sessions
			.filter((session) => this.classifyPriority(session, incomingDedupKey) === "REUSABLE_IDLE")
			.sort((a, b) => b.lastActiveAt - a.lastActiveAt);

		if (reusableCandidates.length > 0) {
			const candidate = reusableCandidates[0];
			return { action: "reuse", session: candidate };
		}

		if (sessions.length < opts.settings.maxConcurrentWindows) {
			return { action: "spawn", session: null };
		}
		const latest = [...sessions].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0] ?? null;
		return { action: "cap-blocked", session: latest };
	}

	private allocateWindowNumber(surface: SessionSurface): number {
		const used = new Set<number>();
		for (const session of this.sessions.values()) {
			if (session.surface === surface) {
				used.add(session.windowNumber);
			}
		}
		let n = 1;
		while (used.has(n)) {
			n++;
		}
		return n;
	}

	createSession(opts: {
		snapshot: ClipboardSnapshot | null;
		guard: SecretGuardVerdict | null;
		settings: FloatingCompanionSettings;
		incognito: boolean;
		surface?: SessionSurface;
		actionMode?: CardActionMode;
		visionImage?: ImageInput;
		visionExplicitTarget?: boolean;
	}): FloatingSession {
		const surface: SessionSurface = opts.surface ?? "floating";
		const now = Date.now();
		this.sessionSeq++;
		const sessionId = `fc-${now}-${this.sessionSeq}`;
		const rawText = opts.snapshot?.rawText ?? "";
		const hasText = rawText.trim().length > 0;
		const dedupKey =
			!opts.incognito && opts.snapshot && hasText
				? computeDedupKey(
						opts.snapshot.kind,
						opts.snapshot.targetLang,
						opts.snapshot.contentHash,
					)
				: null;

		const session: FloatingSession = {
			sessionId,
			surface,
			windowNumber: this.allocateWindowNumber(surface),
			dedupKey,
			createdAt: now,
			lastActiveAt: now,
			isPinned: surface === "floating" ? opts.settings.defaultPinned : false,
			isIncognito: opts.incognito,
			bilingualView: opts.settings.defaultBilingual,
			fontScalePct: opts.settings.defaultFontScalePct,
			sourceText: rawText,
			inputDraft: "",
			hasDraftOverride: false,
			clipboardExcludedByOs: Boolean(opts.snapshot?.clipboardExcludedByOs),
			hasRichFormat: Boolean(opts.snapshot?.hasRichFormat),
			sourceKind: opts.snapshot?.kind ?? "text",
			detectedLang: opts.snapshot?.detectedLang ?? "unknown",
			targetLang: opts.snapshot?.targetLang ?? opts.settings.primaryTargetLanguage,
			translatedText: "",
			reasoningText: "",
			isTruncated: false,
			status: opts.guard?.blocked ? "gated" : "idle",
			errorMessage: "",
			errorIsConfig: false,
			secretGuard: opts.guard,
			modelUsed: opts.settings.model,
			hwnd: 0,
			actionMode: opts.actionMode ?? "translate",
			visionImage: opts.visionImage,
			visionExplicitTarget: opts.visionExplicitTarget,
		};

		this.sessions.set(sessionId, session);
		this.notify(sessionId);
		return session;
	}

	private cancelJobSilently(sessionId: string): void {
		const existingJob = this.activeJobs.get(sessionId);
		if (!existingJob) {
			return;
		}
		this.activeJobs.delete(sessionId);
		this.notifyActiveStreamCount();
		existingJob.cancel();
	}

	updateSessionInPlace(
		sessionId: string,
		snapshot: ClipboardSnapshot,
		guard: SecretGuardVerdict,
	): FloatingSession | undefined {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return undefined;
		}
		this.cancelJobSilently(sessionId);

		const hasText = snapshot.rawText.trim().length > 0;
		session.sourceText = snapshot.rawText;
		session.inputDraft = "";
		session.hasDraftOverride = false;
		session.clipboardExcludedByOs = snapshot.clipboardExcludedByOs;
		session.hasRichFormat = snapshot.hasRichFormat;
		session.sourceKind = snapshot.kind;
		session.detectedLang = snapshot.detectedLang;
		session.targetLang = snapshot.targetLang;
		session.dedupKey =
			!session.isIncognito && hasText
				? computeDedupKey(snapshot.kind, snapshot.targetLang, snapshot.contentHash)
				: null;
		session.translatedText = "";
		session.reasoningText = "";
		session.isTruncated = false;
		session.errorMessage = "";
		session.errorIsConfig = false;
		session.secretGuard = guard;
		session.status = guard.blocked ? "gated" : "idle";
		session.actionMode = "translate";
		session.visionImage = undefined;
		session.visionExplicitTarget = undefined;
		session.lastActiveAt = Date.now();

		this.notify(sessionId);
		return session;
	}

	patchSession(sessionId: string, patch: Partial<FloatingSession>): void {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return;
		}
		Object.assign(session, patch, { sessionId: session.sessionId });
		if (patch.lastActiveAt === undefined) {
			session.lastActiveAt = Date.now();
		}
		this.notify(sessionId);
	}

	setPinned(sessionId: string, pinned: boolean): void {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return;
		}
		session.isPinned = pinned;
		session.lastActiveAt = Date.now();
		this.notify(sessionId);
	}

	setSurface(sessionId: string, nextSurface: SessionSurface): FloatingSession | undefined {
		const session = this.sessions.get(sessionId);
		if (!session || session.surface === nextSurface) {
			return session;
		}
		session.surface = nextSurface;
		session.windowNumber = this.allocateWindowNumber(nextSurface);
		if (nextSurface === "sidebar") {
			session.hwnd = 0;
			session.isPinned = false;
		}
		session.lastActiveAt = Date.now();
		this.notify(null);
		return session;
	}

	replaceSourceAndTranslate(
		sessionId: string,
		snapshot: ClipboardSnapshot,
		guard: SecretGuardVerdict,
		settings: FloatingCompanionSettings,
		keys: ApiKeys,
		fetchFn?: FetchFn,
	): boolean {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return false;
		}
		if (isFloatingTranslationPaused(settings)) {
			return false;
		}
		this.updateSessionInPlace(sessionId, snapshot, guard);
		if (!guard.blocked) {
			this.startTranslation(sessionId, settings, keys, fetchFn);
		}
		return true;
	}

	changeTargetLanguageAndRetranslate(
		sessionId: string,
		nextTarget: string,
		settings: FloatingCompanionSettings,
		keys: ApiKeys,
		fetchFn?: FetchFn,
	): boolean {
		const session = this.sessions.get(sessionId);
		const cleanTarget = nextTarget.trim();
		if (!session || !cleanTarget || cleanTarget === session.targetLang) {
			return true;
		}
		if (isFloatingTranslationPaused(settings)) {
			return false;
		}
		const dedupKey =
			!session.isIncognito && session.sourceText.trim().length > 0
				? computeDedupKey(
						session.sourceKind,
						cleanTarget,
						computeContentHash(session.sourceText),
					)
				: null;
		this.patchSession(sessionId, {
			targetLang: cleanTarget,
			dedupKey,
			...(session.visionImage ? { visionExplicitTarget: true } : {}),
		});
		if (session.sourceText.trim() || session.visionImage) {
			this.startTranslation(sessionId, settings, keys, fetchFn);
		}
		return true;
	}

	swapLanguagesAndRetranslate(
		sessionId: string,
		settings: FloatingCompanionSettings,
		keys: ApiKeys,
		fetchFn?: FetchFn,
	): boolean {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return false;
		}
		if (isFloatingTranslationPaused(settings)) {
			return false;
		}

		const prevDetected = session.detectedLang.trim();
		const prevTarget = session.targetLang.trim();
		let nextDetected = prevDetected;
		let nextTarget = prevTarget;

		if (
			prevDetected &&
			prevDetected.toLowerCase() !== "unknown" &&
			prevDetected.toLowerCase() !== prevTarget.toLowerCase()
		) {
			nextDetected = prevTarget;
			nextTarget = prevDetected;
		} else {
			nextTarget =
				prevTarget.toLowerCase() === settings.primaryTargetLanguage.toLowerCase()
					? settings.secondaryTargetLanguage
					: settings.primaryTargetLanguage;
		}

		session.detectedLang = nextDetected;
		session.targetLang = nextTarget;
		if (session.visionImage) {
			session.visionExplicitTarget = true;
		}
		session.dedupKey =
			!session.isIncognito && session.sourceText.trim().length > 0
				? computeDedupKey(
						session.sourceKind,
						nextTarget,
						computeContentHash(session.sourceText),
					)
				: null;
		session.lastActiveAt = Date.now();

		this.notify(sessionId);
		this.startTranslation(sessionId, settings, keys, fetchFn);
		return true;
	}

	startTranslation(
		sessionId: string,
		settings: FloatingCompanionSettings,
		keys: ApiKeys,
		fetchFn?: FetchFn,
		bypassSecretGuard = false,
	): void {
		const session = this.sessions.get(sessionId);
		if (!session) {
			return;
		}

		this.cancelJobSilently(sessionId);

		if (isFloatingTranslationPaused(settings)) {
			if (session.status === "streaming") {
				session.status = "stopped";
			} else if (session.secretGuard?.blocked && !bypassSecretGuard) {
				session.status = "gated";
			}
			session.lastActiveAt = Date.now();
			this.notify(sessionId);
			return;
		}

		if (session.secretGuard?.blocked && !bypassSecretGuard) {
			session.status = "gated";
			session.lastActiveAt = Date.now();
			this.notify(sessionId);
			return;
		}

		if (!session.sourceText.trim()) {
			if (session.visionImage) {
				this.startVisionSessionStream(session, fetchFn);
				return;
			}
			session.status = "idle";
			session.lastActiveAt = Date.now();
			this.notify(sessionId);
			return;
		}

		const mode: CardActionMode = session.actionMode ?? "translate";
		if (mode === "translate" && shouldSkipAutoTranslation(session.sourceKind, settings)) {
			session.translatedText = formatSkippedSourceMarkdown(
				session.sourceText,
				session.sourceKind,
			);
			session.reasoningText = "";
			session.isTruncated = false;
			session.errorMessage = "";
			session.errorIsConfig = false;
			session.modelUsed = session.sourceKind === "url" ? "Skipped (URL)" : "Skipped (Code)";
			session.status = "done";
			session.lastActiveAt = Date.now();
			this.notify(sessionId);
			return;
		}

		let conn;
		try {
			conn = resolveConnection(settings, keys);
		} catch (err) {
			session.status = "error";
			session.errorMessage = err instanceof Error ? err.message : String(err);
			session.errorIsConfig = err instanceof ConfigError;
			session.lastActiveAt = Date.now();
			this.notify(sessionId);
			return;
		}

		const messages = buildFloatingActionMessages({
			mode,
			sourceText: session.sourceText,
			sourceKind: session.sourceKind,
			detectedLang: session.detectedLang,
			targetLang: session.targetLang,
			customRules: settings.translationCustomPrompt,
			skills: mode === "translate" ? this.getActiveSkills?.() : undefined,
		});

		session.status = "streaming";
		session.translatedText = "";
		session.reasoningText = "";
		session.isTruncated = false;
		session.errorMessage = "";
		session.errorIsConfig = false;
		session.modelUsed = conn.model;
		session.lastActiveAt = Date.now();

		const job = streamCompletion(
			conn,
			messages,
			(delta) => {
				if (this.activeJobs.get(sessionId) !== job) return;
				const current = this.sessions.get(sessionId);
				if (!current) return;
				current.translatedText += delta;
				current.lastActiveAt = Date.now();
				this.notify(sessionId);
			},
			fetchFn ?? this.defaultFetchFn,
			(reasoningDelta) => {
				if (this.activeJobs.get(sessionId) !== job) return;
				const current = this.sessions.get(sessionId);
				if (!current) return;
				current.reasoningText += reasoningDelta;
				current.lastActiveAt = Date.now();
				this.notify(sessionId);
			},
		);

		this.activeJobs.set(sessionId, job);
		this.notifyActiveStreamCount();
		this.notify(sessionId);

		job.result
			.then((res) => {
				if (this.activeJobs.get(sessionId) !== job) return;
				this.activeJobs.delete(sessionId);
				this.notifyActiveStreamCount();

				const current = this.sessions.get(sessionId);
				if (!current) return;
				current.translatedText = res.text;
				current.isTruncated = res.truncated;
				current.status = "done";
				current.lastActiveAt = Date.now();
				this.notify(sessionId);
			})
			.catch((err) => {
				const isCurrentJob = this.activeJobs.get(sessionId) === job;
				if (isCurrentJob) {
					this.activeJobs.delete(sessionId);
					this.notifyActiveStreamCount();
				}

				const current = this.sessions.get(sessionId);
				if (!current || !isCurrentJob) return;

				if (err instanceof TranslationCancelled || err instanceof MainTranslationCancelled) {
					current.status = "stopped";
				} else {
					current.status = "error";
					current.errorMessage = err instanceof Error ? err.message : String(err);
					current.errorIsConfig =
						err instanceof ConfigError ||
						err instanceof MainConfigError ||
						(err instanceof ApiError && err.isConfigOrAuthError) ||
						(err instanceof MainApiError &&
							(err.kind === "auth" || err.kind === "not_found" || err.kind === "bad_request"));
				}
				current.lastActiveAt = Date.now();
				this.notify(sessionId);
			});
	}

	private startVisionSessionStream(session: FloatingSession, fetchFn?: FetchFn): void {
		const sessionId = session.sessionId;
		if (!session.visionImage || !this.runVisionStream) {
			session.status = "error";
			session.errorMessage = "当前环境未配置多模态视觉翻译管线。";
			session.errorIsConfig = true;
			session.lastActiveAt = Date.now();
			this.notify(sessionId);
			return;
		}

		session.status = "streaming";
		session.translatedText = "";
		session.reasoningText = "";
		session.isTruncated = false;
		session.errorMessage = "";
		session.errorIsConfig = false;
		session.lastActiveAt = Date.now();

		let jobRef: StreamJob | null = null;
		let started: { model: string; job: TranslationJob };
		try {
			started = this.runVisionStream({
				image: session.visionImage,
				explicitTargetCode: session.visionExplicitTarget ? session.targetLang : undefined,
				fetchFn: fetchFn ?? this.defaultFetchFn,
				onDelta: (delta) => {
					if (!jobRef || this.activeJobs.get(sessionId) !== jobRef) return;
					const current = this.sessions.get(sessionId);
					if (!current) return;
					current.translatedText += delta;
					current.lastActiveAt = Date.now();
					this.notify(sessionId);
				},
				onReasoning: (reasoningDelta) => {
					if (!jobRef || this.activeJobs.get(sessionId) !== jobRef) return;
					const current = this.sessions.get(sessionId);
					if (!current) return;
					current.reasoningText += reasoningDelta;
					current.lastActiveAt = Date.now();
					this.notify(sessionId);
				},
			});
		} catch (err) {
			session.status = "error";
			session.errorMessage = err instanceof Error ? err.message : String(err);
			session.errorIsConfig = err instanceof ConfigError || err instanceof MainConfigError;
			session.lastActiveAt = Date.now();
			this.notify(sessionId);
			return;
		}

		session.modelUsed = started.model;
		const job: StreamJob = {
			result: started.job.result,
			cancel: () => started.job.cancel(),
		};
		jobRef = job;
		this.activeJobs.set(sessionId, job);
		this.notifyActiveStreamCount();
		this.notify(sessionId);

		job.result
			.then((res) => {
				if (this.activeJobs.get(sessionId) !== job) return;
				this.activeJobs.delete(sessionId);
				this.notifyActiveStreamCount();

				const current = this.sessions.get(sessionId);
				if (!current) return;
				current.translatedText = res.text;
				current.isTruncated = res.truncated;
				current.status = "done";
				current.lastActiveAt = Date.now();
				this.notify(sessionId);
			})
			.catch((err) => {
				const isCurrentJob = this.activeJobs.get(sessionId) === job;
				if (isCurrentJob) {
					this.activeJobs.delete(sessionId);
					this.notifyActiveStreamCount();
				}

				const current = this.sessions.get(sessionId);
				if (!current || !isCurrentJob) return;

				if (err instanceof TranslationCancelled || err instanceof MainTranslationCancelled) {
					current.status = "stopped";
				} else {
					current.status = "error";
					current.errorMessage = err instanceof Error ? err.message : String(err);
					current.errorIsConfig =
						err instanceof ConfigError ||
						err instanceof MainConfigError ||
						(err instanceof ApiError && err.isConfigOrAuthError) ||
						(err instanceof MainApiError &&
							(err.kind === "auth" || err.kind === "not_found" || err.kind === "bad_request"));
				}
				current.lastActiveAt = Date.now();
				this.notify(sessionId);
			});
	}

	stopStream(sessionId: string): void {
		const session = this.sessions.get(sessionId);
		const hadJob = this.activeJobs.has(sessionId);
		this.cancelJobSilently(sessionId);

		if (session && (session.status === "streaming" || hadJob)) {
			session.status = "stopped";
			session.lastActiveAt = Date.now();
			this.notify(sessionId);
		}
	}

	stopAllStreams(): void {
		const streamingIds = new Set<string>(this.activeJobs.keys());
		for (const session of this.sessions.values()) {
			if (session.status === "streaming") {
				streamingIds.add(session.sessionId);
			}
		}
		for (const sessionId of streamingIds) {
			this.stopStream(sessionId);
		}
	}

	removeSession(sessionId: string): void {
		this.cancelJobSilently(sessionId);
		const existing = this.sessions.get(sessionId);
		if (existing) {
			existing.visionImage = undefined;
			existing.sourceText = "";
			existing.inputDraft = "";
		}
		if (this.sessions.delete(sessionId)) {
			this.notify(sessionId);
		}
	}

	disposeAll(): void {
		const hadJobs = this.activeJobs.size > 0;
		for (const job of this.activeJobs.values()) {
			job.cancel();
		}
		this.activeJobs.clear();
		if (hadJobs) {
			this.notifyActiveStreamCount();
		}
		for (const session of this.sessions.values()) {
			session.visionImage = undefined;
			session.sourceText = "";
			session.inputDraft = "";
		}
		this.sessions.clear();
		this.notify(null);
	}
}
