export type StreamTimeoutReason = "idle" | "stall" | "reasoning" | "total";

export interface StreamWatchdogTimers {
	setTimeout: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
	clearTimeout: (id: ReturnType<typeof setTimeout>) => void;
	setInterval: (fn: () => void, ms: number) => ReturnType<typeof setInterval>;
	clearInterval: (id: ReturnType<typeof setInterval>) => void;
	now: () => number;
}

export interface StreamWatchdogOptions {
	firstTokenTimeoutMs: number;
	streamStallTimeoutMs: number;
	stallNoticeMs: number;
	maxReasoningWithoutTextMs: number;
	maxTotalTimeoutMs: number;
	onStallNotice?: (elapsedSec: number) => void;
	onTimeout: (reason: StreamTimeoutReason, limitMs: number) => void;
	timers?: StreamWatchdogTimers;
}

export const DEFAULT_IDLE_TIMEOUT_MS = 35_000;
export const DEFAULT_VISION_IDLE_TIMEOUT_MS = 45_000;
export const DEFAULT_STREAM_STALL_TIMEOUT_MS = 15_000;
export const DEFAULT_STREAM_STALL_NOTICE_MS = 5_000;
export const DEFAULT_MAX_REASONING_WITHOUT_TEXT_MS = 45_000;
export const DEFAULT_MAX_TOTAL_TIMEOUT_MS = 120_000;

export function formatStreamTimeoutMessage(actionTitle: string, reason: StreamTimeoutReason, limitMs: number): string {
	const sec = Math.max(1, Math.round(limitMs / 1000));
	switch (reason) {
		case "stall":
			return `${actionTitle}流式输出中断（${sec}秒无新内容），请点击重试。`;
		case "reasoning":
			return `${actionTitle}思考耗时过长（${sec}秒未输出正文），请切换非思考模型或重试。`;
		case "total":
			return `${actionTitle}请求超时（超过${sec}秒），请检查模型服务或重试。`;
		case "idle":
		default:
			return `${actionTitle}响应超时（${sec}秒无响应），请检查模型服务或重试。`;
	}
}

/**
 * Deterministic stream liveness watchdog:
 * - Before first content token: waits up to `firstTokenTimeoutMs`, capping pure reasoning loops at `maxReasoningWithoutTextMs`.
 * - After first content token: tightens silence budget to `streamStallTimeoutMs`, stops letting reasoning reset timers,
 *   and emits periodic stall notices starting at `stallNoticeMs` so the card stays visibly alive.
 * - Enforces a hard `maxTotalTimeoutMs` ceiling and invokes `onTimeout` deterministically at most once.
 */
export class StreamWatchdog {
	private readonly opts: StreamWatchdogOptions;
	private readonly t: StreamWatchdogTimers;
	private idleTimer: ReturnType<typeof setTimeout> | null = null;
	private totalTimer: ReturnType<typeof setTimeout> | null = null;
	private stallTicker: ReturnType<typeof setInterval> | null = null;
	private hasText = false;
	private reasoningStartAt = 0;
	private lastTextAt = 0;
	private disposed = false;

	constructor(opts: StreamWatchdogOptions) {
		this.opts = opts;
		this.t = opts.timers ?? {
			setTimeout: (fn, ms) => setTimeout(fn, ms),
			clearTimeout: (id) => clearTimeout(id),
			setInterval: (fn, ms) => setInterval(fn, ms),
			clearInterval: (id) => clearInterval(id),
			now: () => Date.now(),
		};
	}

	start(): void {
		if (this.disposed) return;
		this.scheduleIdle(this.opts.firstTokenTimeoutMs, "idle");
		this.totalTimer = this.t.setTimeout(() => {
			this.triggerTimeout("total", this.opts.maxTotalTimeoutMs);
		}, this.opts.maxTotalTimeoutMs);
	}

	/** Returns true if reasoning status updates should still be shown (false once content has started or disposed). */
	markReasoning(): boolean {
		if (this.disposed || this.hasText) return false;
		const now = this.t.now();
		if (this.reasoningStartAt === 0) {
			this.reasoningStartAt = now;
		}
		const elapsed = Math.max(0, now - this.reasoningStartAt);
		const remaining = this.opts.maxReasoningWithoutTextMs - elapsed;
		if (remaining <= 0) {
			this.triggerTimeout("reasoning", this.opts.maxReasoningWithoutTextMs);
			return false;
		}
		if (remaining <= this.opts.firstTokenTimeoutMs) {
			this.scheduleIdle(remaining, "reasoning", this.opts.maxReasoningWithoutTextMs);
		} else {
			this.scheduleIdle(this.opts.firstTokenTimeoutMs, "idle");
		}
		return true;
	}

	markText(): void {
		if (this.disposed) return;
		this.hasText = true;
		this.lastTextAt = this.t.now();
		this.clearStallTicker();
		this.scheduleIdle(this.opts.streamStallTimeoutMs, "stall");

		if (this.opts.onStallNotice && this.opts.stallNoticeMs > 0 && this.opts.stallNoticeMs < this.opts.streamStallTimeoutMs) {
			const tickInterval = Math.min(1000, Math.max(25, Math.floor(this.opts.stallNoticeMs / 2)));
			let lastReportedSec = 0;
			this.stallTicker = this.t.setInterval(() => {
				if (this.disposed) return;
				const silentMs = this.t.now() - this.lastTextAt;
				if (silentMs < this.opts.stallNoticeMs) return;
				const sec = Math.max(1, Math.floor(silentMs / 1000));
				if (sec !== lastReportedSec) {
					lastReportedSec = sec;
					this.opts.onStallNotice?.(sec);
				}
			}, tickInterval);
		}
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		this.clearAllTimers();
	}

	private scheduleIdle(delayMs: number, reason: StreamTimeoutReason, reportedLimitMs?: number): void {
		if (this.idleTimer !== null) {
			this.t.clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		const safeDelay = Math.max(1, delayMs);
		const limit = reportedLimitMs ?? delayMs;
		this.idleTimer = this.t.setTimeout(() => {
			this.triggerTimeout(reason, limit);
		}, safeDelay);
	}

	private triggerTimeout(reason: StreamTimeoutReason, limitMs: number): void {
		if (this.disposed) return;
		this.disposed = true;
		this.clearAllTimers();
		this.opts.onTimeout(reason, limitMs);
	}

	private clearStallTicker(): void {
		if (this.stallTicker !== null) {
			this.t.clearInterval(this.stallTicker);
			this.stallTicker = null;
		}
	}

	private clearAllTimers(): void {
		if (this.idleTimer !== null) {
			this.t.clearTimeout(this.idleTimer);
			this.idleTimer = null;
		}
		if (this.totalTimer !== null) {
			this.t.clearTimeout(this.totalTimer);
			this.totalTimer = null;
		}
		this.clearStallTicker();
	}
}
