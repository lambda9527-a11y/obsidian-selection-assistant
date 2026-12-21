import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export function resolveMacCacheHelperPath(homeDir: string = os.homedir()): string {
	return path.join(homeDir, "Library", "Caches", "obsidian-selection-assistant", "bin", "selection-helper-darwin");
}

function sha256Buffer(buf: Buffer): string {
	return createHash("sha256").update(buf).digest("hex");
}

export function stageMacHelperBinary(sourcePath: string, cachePath: string = resolveMacCacheHelperPath()): string {
	mkdirSync(path.dirname(cachePath), { recursive: true });
	const srcBytes = readFileSync(sourcePath);
	const needCopy = (() => {
		if (!existsSync(cachePath)) return true;
		try {
			const dstStat = statSync(cachePath);
			if (srcBytes.byteLength !== dstStat.size) return true;
			return sha256Buffer(srcBytes) !== sha256Buffer(readFileSync(cachePath));
		} catch {
			return true;
		}
	})();
	if (needCopy) {
		const tmpPath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
		writeFileSync(tmpPath, srcBytes, { mode: 0o755 });
		chmodSync(tmpPath, 0o755);
		renameSync(tmpPath, cachePath);
	} else {
		chmodSync(cachePath, 0o755);
	}
	return cachePath;
}
