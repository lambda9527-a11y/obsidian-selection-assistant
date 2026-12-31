export type SettingsTabId =
	| "general"
	| "appearance"
	| "floating"
	| "translation"
	| "prompts"
	| "tts"
	| "screenshot"
	| "diagnostics";

export interface SettingsTabMeta {
	readonly id: SettingsTabId;
	readonly label: string;
	readonly description: string;
}

export const DEFAULT_SETTINGS_TAB: SettingsTabId = "general";

const IS_MAC = process.platform === "darwin";
const OS_LABEL = IS_MAC ? "macOS" : "Windows";
const ALT_MOD_LABEL = IS_MAC ? "Option" : "Alt";

export const SETTINGS_TABS: ReadonlyArray<SettingsTabMeta> = [
	{
		id: "general",
		label: "常规",
		description: "全局总开关、划词与双击触发、非 UIA 兼容模式与各模块概览",
	},
	{
		id: "appearance",
		label: "外观与布局",
		description: "工具栏与结果卡缩放、字体加粗与颜色、按钮排序折叠、东/西方皮肤主题",
	},
	{
		id: "floating",
		label: "悬浮窗与侧栏",
		description: "Alt+A 全局多开悬浮窗、右侧栏标签页、字号调光器及窗口尺寸/位置记忆",
	},
	{
		id: "translation",
		label: "翻译服务",
		description: "API 格式、Endpoint、密钥、模型扫描、Reasoning 与主/副目标语言",
	},
	{
		id: "prompts",
		label: "提示词与 Skill",
		description: "自定义翻译提示词、插件内置 Skill 与本地 / Vault SKILL.md 挂载",
	},
	{
		id: "tts",
		label: "离线朗读",
		description: `${OS_LABEL} 系统语音与 Sherpa-ONNX 纯 CPU 神经模型下载、音色、语速与缓存`,
	},
	{
		id: "screenshot",
		label: "截图与唤起",
		description: `默认保存目录、自动聚焦窗口、视频/无文本快捷键与 ${ALT_MOD_LABEL}+右键唤起`,
	},
	{
		id: "diagnostics",
		label: "安全与诊断",
		description: "禁用应用进程黑名单与 Hermes P0 元数据诊断面板",
	},
];

const SETTINGS_TAB_ID_SET = new Set<string>(SETTINGS_TABS.map((t) => t.id));

export function isSettingsTabId(value: unknown): value is SettingsTabId {
	return typeof value === "string" && SETTINGS_TAB_ID_SET.has(value);
}

export function normalizeSettingsTabId(value: unknown, fallback: SettingsTabId = DEFAULT_SETTINGS_TAB): SettingsTabId {
	return isSettingsTabId(value) ? value : fallback;
}

export function getSettingsTabMeta(id: SettingsTabId): SettingsTabMeta {
	return SETTINGS_TABS.find((t) => t.id === id) ?? SETTINGS_TABS[0];
}

export function getNextSettingsTabId(current: SettingsTabId, key: string): SettingsTabId | null {
	const count = SETTINGS_TABS.length;
	if (count === 0) return null;
	const idx = SETTINGS_TABS.findIndex((t) => t.id === current);
	const safeIdx = idx >= 0 ? idx : 0;
	switch (key) {
		case "ArrowRight":
			return SETTINGS_TABS[(safeIdx + 1) % count].id;
		case "ArrowLeft":
			return SETTINGS_TABS[(safeIdx - 1 + count) % count].id;
		case "Home":
			return SETTINGS_TABS[0].id;
		case "End":
			return SETTINGS_TABS[count - 1].id;
		default:
			return null;
	}
}
