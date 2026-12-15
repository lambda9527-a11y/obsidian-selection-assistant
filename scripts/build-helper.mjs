import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync } from "node:fs";
import path from "node:path";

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
	...sources,
];

execFileSync(cscPath, args, { stdio: ["ignore", "inherit", "inherit"], timeout: 30_000 });
const outExePosix = path.join(outDir, "selection-helper.exe");
if (!isWin) {
	chmodSync(outExePosix, 0o755);
}
console.log(`Built Windows helper -> ${outExePosix}`);
