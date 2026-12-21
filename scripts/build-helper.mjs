import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";

if (process.platform === "darwin") {
	await import("./build-helper-macos.mjs");
	process.exit(0);
}

const projectRoot = process.cwd();
const outDir = process.env.OUT_DIR || path.join(projectRoot, "dist");
mkdirSync(outDir, { recursive: true });

const isWin = process.platform === "win32";
const cscPath = isWin
	? "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"
	: "/mnt/c/Windows/Microsoft.NET/Framework64/v4.0.30319/csc.exe";
const wpfDir = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\WPF";

function toWinPath(p) {
	const resolved = path.resolve(p);
	return isWin ? resolved : execFileSync("wslpath", ["-w", resolved], { encoding: "utf8" }).trim();
}

function toHostPathFromWin(winPath) {
	if (isWin) return winPath;
	const m = /^([A-Za-z]):\\(.*)$/.exec(winPath);
	if (m) {
		return `/mnt/${m[1].toLowerCase()}/${m[2].replace(/\\/g, "/")}`;
	}
	return execFileSync("wslpath", ["-u", winPath], { encoding: "utf8" }).trim();
}

const runtimeDll = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\System.Runtime.dll";
const systemWinMdRefs = [
	"C:\\Windows\\System32\\WinMetadata\\Windows.Foundation.winmd",
	"C:\\Windows\\System32\\WinMetadata\\Windows.Globalization.winmd",
	"C:\\Windows\\System32\\WinMetadata\\Windows.Graphics.winmd",
	"C:\\Windows\\System32\\WinMetadata\\Windows.Media.winmd",
	"C:\\Windows\\System32\\WinMetadata\\Windows.Storage.winmd",
];

function resolveWinRtRefs() {
	if (!existsSync(toHostPathFromWin(runtimeDll))) {
		throw new Error(`Missing required .NET runtime reference on build host: ${runtimeDll}`);
	}
	const missingSystemWinMd = systemWinMdRefs.filter((refPath) => !existsSync(toHostPathFromWin(refPath)));
	if (missingSystemWinMd.length === 0) {
		return [runtimeDll, ...systemWinMdRefs];
	}

	// Fallback for CI runners (e.g. Windows Server) where Windows SDK UnionMetadata provides Windows.winmd.
	const kitsRootWin = "C:\\Program Files (x86)\\Windows Kits\\10\\UnionMetadata";
	const kitsRootHost = toHostPathFromWin(kitsRootWin);
	if (existsSync(kitsRootHost)) {
		const versions = readdirSync(kitsRootHost).sort().reverse();
		for (const ver of versions) {
			const candidateWin = `${kitsRootWin}\\${ver}\\Windows.winmd`;
			if (existsSync(toHostPathFromWin(candidateWin))) {
				return [runtimeDll, candidateWin];
			}
		}
		const flatCandidateWin = `${kitsRootWin}\\Windows.winmd`;
		if (existsSync(toHostPathFromWin(flatCandidateWin))) {
			return [runtimeDll, flatCandidateWin];
		}
	}

	throw new Error(
		`Missing required Windows WinRT metadata references on build host:\n${missingSystemWinMd.map((p) => `  - ${p}`).join("\n")}`,
	);
}

const winRtRefs = resolveWinRtRefs();

const helperDirWin = toWinPath(path.join(projectRoot, "helper")).replace(/\\+$/, "");
const sources = [
	"NativeMethods.cs",
	"HelperUtils.cs",
	"ClipboardGuard.cs",
	"WaveOutPlayer.cs",
	"SherpaTtsBackend.cs",
	"TtsEngine.cs",
	"SelectionEngine.cs",
	"OverlayUI.cs",
	"CaptureEngine.cs",
	"WinRtOcrEngine.cs",
	"ContentRegionDetector.cs",
	"SubRegionScanner.cs",
	"ScrollStitcher.cs",
	"CaptureOverlayForm.cs",
	"Program.cs",
].map((file) => `${helperDirWin}\\${file}`);

const outExe = toWinPath(path.join(outDir, "selection-helper.exe"));

const args = [
	"-nologo",
	"-target:exe",
	"-platform:x64",
	"-optimize+",
	"-utf8output",
	`-out:${outExe}`,
	"-r:System.dll",
	"-r:System.Core.dll",
	"-r:System.Drawing.dll",
	"-r:System.Windows.Forms.dll",
	"-r:System.Web.Extensions.dll",
	`-r:${wpfDir}\\System.Speech.dll`,
	`-r:${wpfDir}\\UIAutomationClient.dll`,
	`-r:${wpfDir}\\UIAutomationTypes.dll`,
	`-r:${wpfDir}\\WindowsBase.dll`,
	...winRtRefs.map((refPath) => `-r:${refPath}`),
	...sources,
];

execFileSync(cscPath, args, { stdio: ["ignore", "inherit", "inherit"], timeout: 30_000 });
const outExePosix = path.join(outDir, "selection-helper.exe");
if (!isWin) {
	chmodSync(outExePosix, 0o755);
}
console.log(`Built Windows helper -> ${outExePosix}`);
