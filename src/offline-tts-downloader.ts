import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
	createReadStream,
	createWriteStream,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	unlinkSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";
import tls from "node:tls";
import { isStrictLoopbackHost } from "./policy.ts";
import {
	applyDownloadMirror,
	getCatalogModelById,
	getCatalogModelInstallDir,
	getRuntimeAssetForPlatform,
	getRuntimeInstallDir,
	inspectLocalTtsModelDir,
	inspectSherpaRuntimeDir,
	resolveEffectiveTtsStorageDir,
	SHERPA_RUNTIME_VERSION,
} from "./offline-tts.ts";

export type DownloadStage = "downloading" | "extracting" | "verifying";

export interface DownloadProgress {
	taskId: string;
	label: string;
	stage: DownloadStage;
	downloadedBytes: number;
	totalBytes: number;
	percent: number | null;
}

export interface ProxyResolution {
	type: "direct" | "http" | "socks";
	host?: string;
	port?: number;
	raw?: string;
}

export type ResolveProxyFn = (url: string) => Promise<ProxyResolution>;

function isRetryableFsError(err: unknown): boolean {
	const code = (err as NodeJS.ErrnoException | null)?.code;
	return code === "EBUSY" || code === "EPERM" || code === "EACCES" || code === "ENOTEMPTY";
}

async function sleepMs(ms: number): Promise<void> {
	await new Promise((r) => setTimeout(r, ms));
}

interface RetryFsOptions {
	retries: number;
	baseDelayMs: number;
	ignoreFailure?: boolean;
}

async function retryFsOp(op: () => void, { retries, baseDelayMs, ignoreFailure = false }: RetryFsOptions): Promise<void> {
	for (let i = 0; i <= retries; i++) {
		try {
			op();
			return;
		} catch (err) {
			if (!isRetryableFsError(err) || i === retries) {
				if (ignoreFailure) return;
				throw err;
			}
			await sleepMs(baseDelayMs * (i + 1));
		}
	}
}

async function unlinkWithRetry(filePath: string, retries = 5): Promise<void> {
	await retryFsOp(
		() => {
			if (existsSync(filePath)) unlinkSync(filePath);
		},
		{ retries, baseDelayMs: 60, ignoreFailure: true },
	);
}

async function removeDirWithRetry(dirPath: string, retries = 6): Promise<void> {
	await retryFsOp(
		() => {
			if (existsSync(dirPath)) rmSync(dirPath, { recursive: true, force: true });
		},
		{ retries, baseDelayMs: 100 },
	);
}

async function renameWithRetry(src: string, dest: string, retries = 6): Promise<void> {
	await retryFsOp(() => renameSync(src, dest), { retries, baseDelayMs: 100 });
}

function stripIpv6Brackets(host: string): string {
	if (host.startsWith("[") && host.endsWith("]")) {
		return host.slice(1, -1);
	}
	return host;
}

function formatHostForUrl(host: string): string {
	const clean = stripIpv6Brackets(host);
	return clean.includes(":") ? `[${clean}]` : clean;
}

export function parseProxyRule(rule: string): ProxyResolution {
	const clean = (rule ?? "").trim();
	if (!clean || /^DIRECT$/i.test(clean)) return { type: "direct" };
	const first = clean.split(";")[0].trim();

	const pacMatch = /^(PROXY|HTTPS|SOCKS5?)\s+(\[[^\]]+\]|[^:\s]+):(\d+)$/i.exec(first);
	if (pacMatch) {
		const isSocks = pacMatch[1].toUpperCase().startsWith("SOCKS");
		const rawHost = pacMatch[2];
		const port = Number(pacMatch[3]);
		const scheme = isSocks ? "socks5h" : "http";
		return {
			type: isSocks ? "socks" : "http",
			host: stripIpv6Brackets(rawHost),
			port,
			raw: `${scheme}://${formatHostForUrl(rawHost)}:${port}`,
		};
	}

	try {
		const u = new URL(first);
		const defaultPort = u.protocol === "https:" ? 443 : 80;
		const port = u.port ? Number(u.port) : defaultPort;
		const host = stripIpv6Brackets(u.hostname);
		if (u.protocol === "http:" || u.protocol === "https:") {
			return { type: "http", host, port, raw: first };
		}
		if (u.protocol.startsWith("socks")) {
			return { type: "socks", host, port, raw: first };
		}
	} catch {
		// ignore malformed rule
	}
	return { type: "direct" };
}

async function defaultResolveProxy(targetUrl: string): Promise<ProxyResolution> {
	try {
		const req = typeof require === "function" ? require : null;
		if (req) {
			const electron = req("electron") as {
				remote?: { session?: { defaultSession?: { resolveProxy?: (u: string) => Promise<string> } } };
			};
			const resolver = electron?.remote?.session?.defaultSession?.resolveProxy;
			if (typeof resolver === "function") {
				const rule = await resolver(targetUrl);
				const parsed = parseProxyRule(rule);
				if (parsed.type !== "direct") return parsed;
			}
		}
	} catch {
		// fall through to env vars
	}

	const isHttps = targetUrl.toLowerCase().startsWith("https:");
	const envVal = isHttps
		? (process.env.HTTPS_PROXY ?? process.env.https_proxy ?? process.env.ALL_PROXY ?? process.env.all_proxy ?? "")
		: (process.env.HTTP_PROXY ?? process.env.http_proxy ?? process.env.ALL_PROXY ?? process.env.all_proxy ?? "");
	return parseProxyRule(envVal);
}

function openHttpConnectTunnel(
	proxyHost: string,
	proxyPort: number,
	targetHost: string,
	targetPort: number,
	signal?: AbortSignal,
): Promise<net.Socket> {
	return new Promise((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("下载已取消"));
			return;
		}
		let settled = false;
		const finish = (err: Error | null, sock?: net.Socket) => {
			if (settled) return;
			settled = true;
			if (signal) signal.removeEventListener("abort", onAbort);
			socket.off("data", onData);
			socket.off("end", onPrematureClose);
			socket.off("close", onPrematureClose);
			if (err) {
				try {
					socket.destroy();
				} catch {
					// ignore
				}
				reject(err);
			} else if (sock) {
				resolve(sock);
			}
		};

		const socket = net.connect({ host: proxyHost, port: proxyPort });
		socket.setTimeout(25_000, () => finish(new Error("代理连接超时")));
		const onAbort = () => finish(new Error("下载已取消"));
		const onPrematureClose = () => finish(new Error("代理连接提前断开"));
		if (signal) signal.addEventListener("abort", onAbort, { once: true });

		let headerBuf = "";
		const connectHost = formatHostForUrl(targetHost);
		socket.once("error", (err) => finish(err));
		socket.once("end", onPrematureClose);
		socket.once("close", onPrematureClose);
		socket.once("connect", () => {
			socket.write(
				`CONNECT ${connectHost}:${targetPort} HTTP/1.1\r\nHost: ${connectHost}:${targetPort}\r\nProxy-Connection: Keep-Alive\r\n\r\n`,
			);
		});
		const onData = (chunk: Buffer) => {
			headerBuf += chunk.toString("latin1");
			const headerEnd = headerBuf.indexOf("\r\n\r\n");
			if (headerEnd === -1) {
				if (headerBuf.length > 16_384) finish(new Error("代理响应头过长"));
				return;
			}
			socket.setTimeout(0);
			const statusLine = headerBuf.slice(0, headerBuf.indexOf("\r\n"));
			if (!/^HTTP\/1\.[01]\s+200\b/i.test(statusLine)) {
				finish(new Error(`代理 CONNECT 失败：${statusLine}`));
				return;
			}
			finish(null, socket);
		};
		socket.on("data", onData);
	});
}

async function downloadViaCurlFallback(
	url: string,
	partPath: string,
	proxyRaw: string,
	enforceHttps: boolean,
	signal?: AbortSignal,
	onProgress?: (downloadedBytes: number, totalBytes: number) => void,
): Promise<void> {
	const curlBin = process.platform === "win32" ? "curl.exe" : "curl";
	const args = ["-fSL", "--connect-timeout", "25", "--retry", "1"];
	if (enforceHttps) {
		args.push("--proto", "=https", "--proto-redir", "=https");
	}
	if (proxyRaw) {
		args.push("--proxy", proxyRaw);
	}
	args.push("-o", partPath, "--", url);

	await new Promise<void>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("下载已取消"));
			return;
		}
		const child = spawn(curlBin, args, { windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
		let stderr = "";
		const timer = setInterval(() => {
			try {
				if (existsSync(partPath)) {
					const size = statSync(partPath).size;
					onProgress?.(size, 0);
				}
			} catch {
				// ignore
			}
		}, 400);

		const onAbort = () => {
			try {
				child.kill();
			} catch {
				// ignore
			}
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		child.stderr?.on("data", (d: Buffer) => {
			stderr = `${stderr}${d.toString("utf8")}`.slice(-1000);
		});
		child.once("error", (err) => {
			clearInterval(timer);
			signal?.removeEventListener("abort", onAbort);
			reject(new Error(`curl 下载启动失败：${err.message}`));
		});
		child.once("close", (code) => {
			clearInterval(timer);
			signal?.removeEventListener("abort", onAbort);
			if (signal?.aborted) {
				reject(new Error("下载已取消"));
				return;
			}
			if (code === 0) resolve();
			else reject(new Error(`下载失败 (curl exit ${code})${stderr ? `: ${stderr.trim()}` : ""}`));
		});
	});
}

export async function computeFileSha256(filePath: string, signal?: AbortSignal): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("操作已取消"));
			return;
		}
		const hash = createHash("sha256");
		const stream = createReadStream(filePath);
		const onAbort = () => {
			stream.destroy();
			reject(new Error("操作已取消"));
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		stream.on("data", (chunk: Buffer | string) => hash.update(chunk));
		stream.once("error", (err) => {
			signal?.removeEventListener("abort", onAbort);
			reject(err);
		});
		stream.once("end", () => {
			signal?.removeEventListener("abort", onAbort);
			resolve(hash.digest("hex"));
		});
	});
}

export interface StreamDownloadOptions {
	signal?: AbortSignal;
	onProgress?: (downloadedBytes: number, totalBytes: number) => void;
	resolveProxy?: ResolveProxyFn;
	maxRedirects?: number;
}

function validateDownloadUrl(rawUrl: string, initialIsHttps: boolean): URL {
	const parsed = new URL(rawUrl);
	if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
		throw new Error(`不支持的下载协议：${parsed.protocol}`);
	}
	if (initialIsHttps && parsed.protocol !== "https:") {
		throw new Error("拒绝不安全的 HTTPS→HTTP 重定向降级");
	}
	if (parsed.protocol === "http:" && !isStrictLoopbackHost(parsed.hostname)) {
		throw new Error("禁止从非本机 HTTP 明文地址下载模型");
	}
	return parsed;
}

function openDownloadRequest(
	parsed: URL,
	targetPort: number,
	tunnelSocket: net.Socket | undefined,
	headers: Record<string, string>,
	onResponse: (res: http.IncomingMessage) => void,
): http.ClientRequest {
	const isHttps = parsed.protocol === "https:";
	const host = stripIpv6Brackets(parsed.hostname);
	const baseOpts: http.RequestOptions = {
		hostname: host,
		port: targetPort,
		path: `${parsed.pathname}${parsed.search}`,
		method: "GET",
		headers,
	};
	if (!isHttps) {
		return http.request(baseOpts, onResponse);
	}

	const httpsOpts: https.RequestOptions = { ...baseOpts };
	if (tunnelSocket) {
		httpsOpts.createConnection = () => tls.connect({ socket: tunnelSocket, servername: host });
		httpsOpts.agent = false;
	}
	return https.request(httpsOpts, onResponse);
}

/**
 * Streams a URL to `destPath` atomically via `destPath.part`, following redirects while blocking
 * HTTPS->HTTP downgrades and remote plaintext HTTP, checking completeness, and honoring proxies.
 */
export async function streamDownloadFile(
	url: string,
	destPath: string,
	options: StreamDownloadOptions = {},
): Promise<void> {
	mkdirSync(path.dirname(destPath), { recursive: true });
	const partPath = `${destPath}.part`;
	const maxRedirects = options.maxRedirects ?? 10;
	const resolveProxy = options.resolveProxy ?? defaultResolveProxy;
	const initialParsed = new URL(url);
	const initialIsHttps = initialParsed.protocol === "https:";

	const fetchAttempt = async (currentUrl: string, hopsLeft: number): Promise<void> => {
		if (options.signal?.aborted) throw new Error("下载已取消");
		const parsed = validateDownloadUrl(currentUrl, initialIsHttps);
		const isHttps = parsed.protocol === "https:";
		// Local plaintext HTTP downloads must bypass external proxies so loopback restriction cannot be defeated by a remote proxy.
		const proxy: ProxyResolution = isHttps ? await resolveProxy(currentUrl) : { type: "direct" };
		if (proxy.type === "socks" && proxy.raw) {
			await downloadViaCurlFallback(
				currentUrl,
				partPath,
				proxy.raw,
				isHttps,
				options.signal,
				options.onProgress,
			);
			return;
		}

		const defaultPort = isHttps ? 443 : 80;
		const targetPort = parsed.port ? Number(parsed.port) : defaultPort;

		let tunnelSocket: net.Socket | undefined;
		if (proxy.type === "http" && proxy.host && proxy.port && isHttps) {
			tunnelSocket = await openHttpConnectTunnel(
				proxy.host,
				proxy.port,
				stripIpv6Brackets(parsed.hostname),
				targetPort,
				options.signal,
			);
		}

		let redirectTarget: string | null = null;

		await new Promise<void>((resolve, reject) => {
			let settled = false;
			let fileStream: ReturnType<typeof createWriteStream> | null = null;
			let req: http.ClientRequest | null = null;

			const fail = (err: Error) => {
				if (settled) return;
				settled = true;
				options.signal?.removeEventListener("abort", onAbort);
				try {
					req?.destroy();
				} catch {
					// ignore
				}
				try {
					tunnelSocket?.destroy();
				} catch {
					// ignore
				}
				if (fileStream && !fileStream.closed) {
					const fsToClose = fileStream;
					fileStream = null;
					fsToClose.once("close", () => reject(err));
					try {
						fsToClose.destroy();
					} catch {
						reject(err);
					}
					return;
				}
				reject(err);
			};

			const succeed = () => {
				if (settled) return;
				settled = true;
				options.signal?.removeEventListener("abort", onAbort);
				resolve();
			};

			const onAbort = () => fail(new Error("下载已取消"));
			options.signal?.addEventListener("abort", onAbort, { once: true });

			const headers: Record<string, string> = {
				"User-Agent": "obsidian-selection-assistant/2.0",
				Accept: "*/*",
			};

			const onResponse = (res: http.IncomingMessage) => {
				const status = res.statusCode ?? 0;
				if ([301, 302, 303, 307, 308].includes(status) && res.headers.location) {
					res.resume();
					if (hopsLeft <= 0) {
						fail(new Error("下载重定向次数过多"));
						return;
					}
					redirectTarget = new URL(res.headers.location, currentUrl).toString();
					succeed();
					return;
				}
				if (status < 200 || status >= 300) {
					res.resume();
					fail(new Error(`服务器返回 HTTP ${status}`));
					return;
				}

				const totalBytes = Number(res.headers["content-length"] ?? 0) || 0;
				let downloadedBytes = 0;
				let lastReport = 0;
				let responseComplete = false;
				fileStream = createWriteStream(partPath);
				fileStream.on("error", (err) => fail(err));

				res.on("data", (chunk: Buffer) => {
					downloadedBytes += chunk.length;
					const now = Date.now();
					if (now - lastReport >= 120) {
						lastReport = now;
						options.onProgress?.(downloadedBytes, totalBytes);
					}
				});
				res.on("aborted", () => fail(new Error("下载连接意外中断")));
				res.on("error", (err) => fail(err));
				res.on("end", () => {
					responseComplete = Boolean(res.complete);
				});
				fileStream.on("close", () => {
					if (settled) return;
					if (!responseComplete) {
						fail(new Error("下载未完整结束（连接提前关闭）"));
						return;
					}
					if (totalBytes > 0 && downloadedBytes !== totalBytes) {
						fail(new Error(`下载内容不完整（预期 ${totalBytes} 字节，实际 ${downloadedBytes} 字节）`));
						return;
					}
					options.onProgress?.(downloadedBytes, totalBytes || downloadedBytes);
					succeed();
				});
				res.pipe(fileStream);
			};

			req = openDownloadRequest(parsed, targetPort, tunnelSocket, headers, onResponse);
			req.setTimeout(30_000, () => fail(new Error("下载连接超时")));
			req.on("error", (err) => fail(err));
			req.end();
		});

		if (redirectTarget) {
			await fetchAttempt(redirectTarget, hopsLeft - 1);
		}
	};

	try {
		await fetchAttempt(url, maxRedirects);
		await unlinkWithRetry(destPath);
		await renameWithRetry(partPath, destPath);
	} catch (err) {
		await unlinkWithRetry(partPath);
		throw err;
	}
}

function resolveTarExecutable(): string {
	if (process.platform === "win32") {
		const sysRoot = process.env.SystemRoot || "C:\\Windows";
		const winTar = path.join(sysRoot, "System32", "tar.exe");
		if (existsSync(winTar)) return winTar;
		return "tar.exe";
	}
	return "tar";
}

function runTarCapture(tarBin: string, args: string[], timeoutMs: number, signal?: AbortSignal): Promise<string> {
	return new Promise<string>((resolve, reject) => {
		if (signal?.aborted) {
			reject(new Error("操作已取消"));
			return;
		}
		const child = spawn(tarBin, args, {
			windowsHide: true,
			stdio: ["ignore", "pipe", "pipe"],
		});
		let stdout = "";
		let stderr = "";
		const killTimer = setTimeout(() => {
			try {
				child.kill();
			} catch {
				// ignore
			}
			reject(new Error(`tar 执行超时（超过 ${Math.round(timeoutMs / 1000)} 秒）`));
		}, timeoutMs);

		const onAbort = () => {
			try {
				child.kill();
			} catch {
				// ignore
			}
		};
		signal?.addEventListener("abort", onAbort, { once: true });
		child.stdout?.on("data", (d: Buffer) => {
			stdout += d.toString("utf8");
		});
		child.stderr?.on("data", (d: Buffer) => {
			stderr = `${stderr}${d.toString("utf8")}`.slice(-1000);
		});
		child.once("error", (err) => {
			clearTimeout(killTimer);
			signal?.removeEventListener("abort", onAbort);
			reject(new Error(`无法调用系统 tar：${err.message}`));
		});
		child.once("close", (code) => {
			clearTimeout(killTimer);
			signal?.removeEventListener("abort", onAbort);
			if (signal?.aborted) {
				reject(new Error("操作已取消"));
				return;
			}
			if (code === 0) resolve(stdout);
			else reject(new Error(`tar 失败 (exit ${code})${stderr ? `: ${stderr.trim()}` : ""}`));
		});
	});
}

export function validateTarEntryPaths(entryLines: readonly string[]): void {
	for (const raw of entryLines) {
		const entry = raw.replace(/\r$/, "").trim();
		if (!entry) continue;
		if (entry.startsWith("/") || entry.startsWith("\\") || /^[A-Za-z]:/.test(entry)) {
			throw new Error(`压缩包包含不安全的绝对路径条目：${entry}`);
		}
		const normalizedParts = entry.replace(/\\/g, "/").split("/");
		if (normalizedParts.some((seg) => seg === "..")) {
			throw new Error(`压缩包包含越界路径条目 (Tar Slip)：${entry}`);
		}
	}
}

export function validateTarVerboseListing(verboseLines: readonly string[]): void {
	for (const raw of verboseLines) {
		const line = raw.replace(/\r$/, "");
		if (!line.trim()) continue;
		// Standard tar -tv output starts with mode char: 'l' = symlink, 'h' = hardlink
		if (line.startsWith("l") || line.startsWith("h")) {
			throw new Error(`压缩包包含不安全的符号/硬链接条目：${line.slice(0, 120)}`);
		}
	}
}

function assertSafeExtractedTree(rootDir: string): void {
	const resolvedRoot = path.resolve(rootDir);
	const walk = (dir: string) => {
		const entries = readdirSync(dir);
		for (const name of entries) {
			const full = path.join(dir, name);
			const rel = path.relative(resolvedRoot, path.resolve(full));
			if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
				throw new Error(`解压结果越界：${full}`);
			}
			const st = lstatSync(full);
			if (st.isSymbolicLink()) {
				throw new Error(`解压结果包含不允许的符号链接：${name}`);
			}
			if (st.isDirectory()) {
				walk(full);
			}
		}
	};
	walk(resolvedRoot);
}

async function extractTarBz2Archive(
	archivePath: string,
	destDir: string,
	signal?: AbortSignal,
): Promise<void> {
	mkdirSync(destDir, { recursive: true });
	const tarBin = resolveTarExecutable();

	// 1. Pre-flight inspection: reject Tar Slip paths and symlinks/hardlinks before writing to disk
	const pathListing = await runTarCapture(tarBin, ["-tjf", archivePath], 60_000, signal);
	validateTarEntryPaths(pathListing.split("\n"));

	const verboseListing = await runTarCapture(tarBin, ["-tvjf", archivePath], 60_000, signal);
	validateTarVerboseListing(verboseListing.split("\n"));

	// 2. Extract into isolated staging directory
	await runTarCapture(tarBin, ["-xjf", archivePath, "-C", destDir], 180_000, signal);

	// 3. Post-extraction verification: ensure zero symlinks or out-of-tree paths
	assertSafeExtractedTree(destDir);
}

async function replaceDirectorySafely(stagingDir: string, finalDir: string): Promise<void> {
	mkdirSync(path.dirname(finalDir), { recursive: true });
	const backupDir = `${finalDir}.bak-${Date.now()}`;
	let movedOldToBackup = false;

	if (existsSync(finalDir)) {
		await renameWithRetry(finalDir, backupDir);
		movedOldToBackup = true;
	}

	try {
		await renameWithRetry(stagingDir, finalDir);
	} catch (err) {
		if (movedOldToBackup && existsSync(backupDir) && !existsSync(finalDir)) {
			try {
				await renameWithRetry(backupDir, finalDir);
			} catch {
				// rollback best-effort
			}
		}
		throw err;
	}

	if (movedOldToBackup) {
		try {
			await removeDirWithRetry(backupDir);
		} catch {
			// leave stale backup to be cleaned later if temporarily locked
		}
	}
}

export interface DownloadManagerDeps {
	downloadFile?: typeof streamDownloadFile;
	extractArchive?: typeof extractTarBz2Archive;
	resolveProxy?: ResolveProxyFn;
	computeSha256?: typeof computeFileSha256;
	/** Test-only override to skip SHA-256 verification when injecting fake download stubs. */
	skipSha256Verify?: boolean;
}

export class OfflineTtsDownloadManager {
	private active = new Map<string, { controller: AbortController; progress: DownloadProgress }>();
	private listeners = new Set<() => void>();
	private readonly downloadFileFn: typeof streamDownloadFile;
	private readonly extractArchiveFn: typeof extractTarBz2Archive;
	private readonly resolveProxyFn?: ResolveProxyFn;
	private readonly computeSha256Fn: typeof computeFileSha256;
	private readonly skipSha256Verify: boolean;

	constructor(deps: DownloadManagerDeps = {}) {
		this.downloadFileFn = deps.downloadFile ?? streamDownloadFile;
		this.extractArchiveFn = deps.extractArchive ?? extractTarBz2Archive;
		this.resolveProxyFn = deps.resolveProxy;
		this.computeSha256Fn = deps.computeSha256 ?? computeFileSha256;
		this.skipSha256Verify = Boolean(deps.skipSha256Verify);
	}

	onChange(fn: () => void): () => void {
		this.listeners.add(fn);
		return () => this.listeners.delete(fn);
	}

	private notify(): void {
		for (const fn of this.listeners) {
			try {
				fn();
			} catch {
				// ignore listener error
			}
		}
	}

	getProgress(taskId: string): DownloadProgress | null {
		return this.active.get(taskId)?.progress ?? null;
	}

	isBusy(taskId?: string): boolean {
		if (taskId) return this.active.has(taskId);
		return this.active.size > 0;
	}

	cancel(taskId: string): boolean {
		const entry = this.active.get(taskId);
		if (!entry) return false;
		entry.controller.abort();
		return true;
	}

	cancelAll(): void {
		for (const entry of this.active.values()) {
			entry.controller.abort();
		}
	}

	private setProgress(taskId: string, progress: DownloadProgress): void {
		const entry = this.active.get(taskId);
		if (!entry) return;
		entry.progress = progress;
		this.notify();
	}

	private setStage(taskId: string, label: string, stage: DownloadStage): void {
		this.setProgress(taskId, {
			taskId,
			label,
			stage,
			downloadedBytes: 0,
			totalBytes: 0,
			percent: null,
		});
	}

	private async downloadAndInstallArchive<T>(opts: {
		taskId: string;
		label: string;
		storageDir: string;
		archiveName: string;
		stagingPrefix: string;
		url: string;
		mirror: string;
		estimatedBytes: number;
		sha256?: string;
		expectedBytes?: number;
		installDir: string;
		signal: AbortSignal;
		validateStaging: (stagingDir: string) => void;
		afterInstall: (installDir: string) => T;
	}): Promise<T> {
		const tmpRoot = path.join(opts.storageDir, ".tmp");
		mkdirSync(tmpRoot, { recursive: true });
		const stamp = Date.now();
		const archivePath = path.join(tmpRoot, `${opts.archiveName}.${stamp}`);
		const stagingDir = path.join(tmpRoot, `${opts.stagingPrefix}-${stamp}`);

		try {
			const effectiveUrl = applyDownloadMirror(opts.url, opts.mirror);
			await this.downloadFileFn(effectiveUrl, archivePath, {
				signal: opts.signal,
				resolveProxy: this.resolveProxyFn,
				onProgress: (downloadedBytes, totalBytes) => {
					const expected = totalBytes || opts.estimatedBytes;
					const percent = expected > 0 ? Math.min(100, Math.round((downloadedBytes / expected) * 100)) : null;
					this.setProgress(opts.taskId, {
						taskId: opts.taskId,
						label: opts.label,
						stage: "downloading",
						downloadedBytes,
						totalBytes: expected,
						percent,
					});
				},
			});

			this.setStage(opts.taskId, opts.label, "verifying");
			await this.verifyArchiveIntegrity(archivePath, opts.sha256, opts.expectedBytes, opts.signal);

			this.setStage(opts.taskId, opts.label, "extracting");
			await this.extractArchiveFn(archivePath, stagingDir, opts.signal);

			this.setStage(opts.taskId, opts.label, "verifying");
			opts.validateStaging(stagingDir);

			await replaceDirectorySafely(stagingDir, opts.installDir);
			return opts.afterInstall(opts.installDir);
		} finally {
			await unlinkWithRetry(archivePath);
			try {
				await removeDirWithRetry(stagingDir);
			} catch {
				// ignore
			}
		}
	}

	private async verifyArchiveIntegrity(
		archivePath: string,
		expectedSha256: string | undefined,
		expectedBytes: number | undefined,
		signal?: AbortSignal,
	): Promise<void> {
		if (this.skipSha256Verify) return;
		if (expectedSha256) {
			const actual = await this.computeSha256Fn(archivePath, signal);
			if (actual.toLowerCase() !== expectedSha256.toLowerCase()) {
				throw new Error(
					`文件 SHA-256 完整性校验失败（已阻止解压执行）：预期 ${expectedSha256.slice(0, 12)}…，实际 ${actual.slice(0, 12)}…`,
				);
			}
			return;
		}
		if (expectedBytes && expectedBytes > 0) {
			const actualSize = statSync(archivePath).size;
			if (actualSize !== expectedBytes) {
				throw new Error(`文件大小校验失败：预期 ${expectedBytes} 字节，实际 ${actualSize} 字节`);
			}
		}
	}

	async ensureRuntimeInstalled(
		storageDirOverride: string,
		mirror: string,
		parentSignal?: AbortSignal,
	): Promise<string> {
		const storageDir = resolveEffectiveTtsStorageDir(storageDirOverride);
		const installDir = getRuntimeInstallDir(storageDir);
		const current = inspectSherpaRuntimeDir(installDir);
		if (current.installed) return current.runtimeDir;

		const asset = getRuntimeAssetForPlatform();
		if (!asset) {
			throw new Error(`当前平台 (${process.platform}) 暂不支持自动下载 Sherpa-ONNX 运行时。`);
		}

		const taskId = "runtime";
		if (this.active.has(taskId)) {
			throw new Error("Sherpa-ONNX 运行时正在下载中，请稍候。");
		}
		const controller = new AbortController();
		const onParentAbort = () => controller.abort();
		if (parentSignal) {
			if (parentSignal.aborted) throw new Error("下载已取消");
			parentSignal.addEventListener("abort", onParentAbort, { once: true });
		}

		const label = `Sherpa-ONNX ${SHERPA_RUNTIME_VERSION} 运行时`;
		const estimatedBytes = Math.round(asset.sizeMb * 1024 * 1024);
		this.active.set(taskId, {
			controller,
			progress: {
				taskId,
				label,
				stage: "downloading",
				downloadedBytes: 0,
				totalBytes: estimatedBytes,
				percent: 0,
			},
		});
		this.notify();

		try {
			return await this.downloadAndInstallArchive({
				taskId,
				label,
				storageDir,
				archiveName: asset.archiveName,
				stagingPrefix: "runtime-extract",
				url: asset.url,
				mirror,
				estimatedBytes,
				sha256: asset.sha256,
				installDir,
				signal: controller.signal,
				validateStaging: (stagingDir) => {
					const check = inspectSherpaRuntimeDir(stagingDir);
					if (!check.installed) {
						throw new Error(`运行时校验失败，缺少文件：${check.missingFiles.join(", ")}`);
					}
				},
				afterInstall: (dir) => {
					const finalCheck = inspectSherpaRuntimeDir(dir);
					if (!finalCheck.installed) {
						throw new Error("运行时安装后校验失败。");
					}
					return finalCheck.runtimeDir;
				},
			});
		} finally {
			parentSignal?.removeEventListener("abort", onParentAbort);
			this.active.delete(taskId);
			this.notify();
		}
	}

	async downloadCatalogModel(modelId: string, storageDirOverride: string, mirror: string): Promise<string> {
		const model = getCatalogModelById(modelId);
		if (!model) {
			throw new Error(`未知的内置语音模型：${modelId}`);
		}
		if (this.active.has(modelId)) {
			throw new Error(`模型 ${model.name} 正在下载中，请稍候。`);
		}

		// Reserve modelId slot immediately so the UI shows cancel/progress and prevents duplicate clicks
		// while ensureRuntimeInstalled runs.
		const storageDir = resolveEffectiveTtsStorageDir(storageDirOverride);
		const installDir = getCatalogModelInstallDir(storageDir, model.id);
		const estimatedBytes = Math.round(model.sizeMb * 1024 * 1024);
		const controller = new AbortController();
		this.active.set(modelId, {
			controller,
			progress: {
				taskId: modelId,
				label: model.name,
				stage: "downloading",
				downloadedBytes: 0,
				totalBytes: estimatedBytes,
				percent: null,
			},
		});
		this.notify();

		try {
			await this.ensureRuntimeInstalled(storageDirOverride, mirror, controller.signal);
			if (controller.signal.aborted) throw new Error("下载已取消");

			this.setProgress(modelId, {
				taskId: modelId,
				label: model.name,
				stage: "downloading",
				downloadedBytes: 0,
				totalBytes: estimatedBytes,
				percent: 0,
			});

			return await this.downloadAndInstallArchive({
				taskId: modelId,
				label: model.name,
				storageDir,
				archiveName: model.archiveName,
				stagingPrefix: `model-extract-${model.id}`,
				url: model.url,
				mirror,
				estimatedBytes,
				sha256: model.sha256,
				expectedBytes: model.expectedBytes,
				installDir,
				signal: controller.signal,
				validateStaging: (stagingDir) => {
					const check = inspectLocalTtsModelDir(stagingDir);
					if (!check.ok) {
						throw new Error(`模型校验失败：${check.error}`);
					}
				},
				afterInstall: (dir) => dir,
			});
		} finally {
			this.active.delete(modelId);
			this.notify();
		}
	}

	async deleteCatalogModel(modelId: string, storageDirOverride: string): Promise<boolean> {
		const model = getCatalogModelById(modelId);
		if (!model) return false;
		if (this.active.has(modelId)) {
			this.cancel(modelId);
		}
		const storageDir = resolveEffectiveTtsStorageDir(storageDirOverride);
		const installDir = getCatalogModelInstallDir(storageDir, model.id);
		if (!existsSync(installDir)) return false;
		await removeDirWithRetry(installDir, 8);
		this.notify();
		return true;
	}
}
