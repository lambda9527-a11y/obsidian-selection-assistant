export type SkinCategory = "default" | "east" | "west";
export type SolarSeason = "all" | "spring" | "summer" | "autumn" | "winter";

export interface SkinColors {
	surface: string;
	surfaceTop: string;
	surfaceBottom: string;
	surfaceAlt: string;
	border: string;
	highlightTop: string;
	textPrimary: string;
	textMuted: string;
	hoverBg: string;
	accentBg: string;
	accentHoverBg: string;
	accentText: string;
	dangerBg: string;
	dangerText: string;
	divider: string;
	isDark: boolean;
}

export interface SkinPreset {
	id: string;
	category: "east" | "west";
	season?: Exclude<SolarSeason, "all">;
	name: string;
	subtitle: string;
	badge: string;
	colors: SkinColors;
}

export const DEFAULT_EAST_SKIN_ID = "qingming";
export const DEFAULT_WEST_SKIN_ID = "christmas";

interface SkinColorSpec {
	surface: string;
	surfaceTop: string;
	surfaceBottom: string;
	surfaceAlt: string;
	border: string;
	textPrimary?: string;
	textMuted?: string;
	hoverBg: string;
	accentBg: string;
	accentHoverBg: string;
	accentText?: string;
	divider: string;
	highlightTop?: string;
}

function buildSkinColors(isDark: boolean, spec: SkinColorSpec): SkinColors {
	return {
		surface: spec.surface,
		surfaceTop: spec.surfaceTop,
		surfaceBottom: spec.surfaceBottom,
		surfaceAlt: spec.surfaceAlt,
		border: spec.border,
		highlightTop: spec.highlightTop ?? (isDark ? "#26FFFFFF" : "#E0FFFFFF"),
		textPrimary: spec.textPrimary ?? (isDark ? "#F5F7FA" : "#1A222D"),
		textMuted: spec.textMuted ?? (isDark ? "#B4BECE" : "#526072"),
		hoverBg: spec.hoverBg,
		accentBg: spec.accentBg,
		accentHoverBg: spec.accentHoverBg,
		accentText: spec.accentText ?? "#FFFFFF",
		dangerBg: "#DC2626",
		dangerText: "#FFFFFF",
		divider: spec.divider,
		isDark,
	};
}

function darkSkin(spec: SkinColorSpec): SkinColors {
	return buildSkinColors(true, spec);
}

function lightSkin(spec: SkinColorSpec): SkinColors {
	return buildSkinColors(false, spec);
}

/**
 * 东方风格：中国传统二十四节气（按春/夏/秋/冬四季编排，严格校验文字可读性与对比度）。
 */
export const EAST_SOLAR_TERM_SKINS: readonly SkinPreset[] = [
	// ── 春 Spring (6) ──
	{
		id: "lichun",
		category: "east",
		season: "spring",
		name: "立春",
		subtitle: "东君嫩柳 · 新绿",
		badge: "春",
		colors: lightSkin({
			surface: "#F3FAF2",
			surfaceTop: "#FAFFFA",
			surfaceBottom: "#E7F5E5",
			surfaceAlt: "#EBF6E9",
			border: "#B7D9B4",
			textPrimary: "#18301B",
			textMuted: "#47664B",
			hoverBg: "#DCEFD9",
			accentBg: "#2E7D32",
			accentHoverBg: "#256628",
			divider: "#C8E3C5",
		}),
	},
	{
		id: "yushui",
		category: "east",
		season: "spring",
		name: "雨水",
		subtitle: "天青烟雨 · 润玉",
		badge: "春",
		colors: lightSkin({
			surface: "#F0F6F8",
			surfaceTop: "#F8FCFD",
			surfaceBottom: "#E3EEF2",
			surfaceAlt: "#E8F2F5",
			border: "#B3CCD6",
			textPrimary: "#182D36",
			textMuted: "#4A6570",
			hoverBg: "#D7E8EE",
			accentBg: "#2F6F87",
			accentHoverBg: "#255B70",
			divider: "#C5DBE3",
		}),
	},
	{
		id: "jingzhe",
		category: "east",
		season: "spring",
		name: "惊蛰",
		subtitle: "桃夭春雷 · 黛绯",
		badge: "春",
		colors: darkSkin({
			surface: "#261E2E",
			surfaceTop: "#33283E",
			surfaceBottom: "#1D1624",
			surfaceAlt: "#1B1522",
			border: "#5B466E",
			textPrimary: "#FAF3F7",
			textMuted: "#C9B7CE",
			hoverBg: "#3F304D",
			accentBg: "#C9476A",
			accentHoverBg: "#B03959",
			divider: "#4A3959",
		}),
	},
	{
		id: "chunfen",
		category: "east",
		season: "spring",
		name: "春分",
		subtitle: "杏花昼夜 · 绯白",
		badge: "春",
		colors: lightSkin({
			surface: "#FCF5F2",
			surfaceTop: "#FFFBF9",
			surfaceBottom: "#F6E9E3",
			surfaceAlt: "#F7ECE7",
			border: "#E2C2B7",
			textPrimary: "#331F1B",
			textMuted: "#6F5049",
			hoverBg: "#F2DDD5",
			accentBg: "#B84A4A",
			accentHoverBg: "#9C3B3B",
			divider: "#EBD2C9",
		}),
	},
	{
		id: "qingming",
		category: "east",
		season: "spring",
		name: "清明",
		subtitle: "秘色青瓷 · 柳青",
		badge: "春",
		colors: lightSkin({
			surface: "#EEF7F4",
			surfaceTop: "#F6FCFA",
			surfaceBottom: "#E1EFEA",
			surfaceAlt: "#E5F2EE",
			border: "#AED1C6",
			textPrimary: "#17312B",
			textMuted: "#456860",
			hoverBg: "#D3EAE2",
			accentBg: "#277965",
			accentHoverBg: "#1F6353",
			divider: "#C2DFD5",
		}),
	},
	{
		id: "guyu",
		category: "east",
		season: "spring",
		name: "谷雨",
		subtitle: "牡丹茶烟 · 绯绿",
		badge: "春",
		colors: lightSkin({
			surface: "#F7F6EE",
			surfaceTop: "#FDFCF7",
			surfaceBottom: "#ECEAD9",
			surfaceAlt: "#F0EFE1",
			border: "#CFCBB2",
			textPrimary: "#2B2A1C",
			textMuted: "#5E5C45",
			hoverBg: "#E5E2CE",
			accentBg: "#9E3B59",
			accentHoverBg: "#852F4A",
			divider: "#DDD9C3",
		}),
	},

	// ── 夏 Summer (6) ──
	{
		id: "lixia",
		category: "east",
		season: "summer",
		name: "立夏",
		subtitle: "青梅初暑 · 松石",
		badge: "夏",
		colors: darkSkin({
			surface: "#182C2B",
			surfaceTop: "#213B39",
			surfaceBottom: "#122120",
			surfaceAlt: "#111F1E",
			border: "#36615E",
			textPrimary: "#F0FAF8",
			textMuted: "#A8CCC8",
			hoverBg: "#294A48",
			accentBg: "#197D64",
			accentHoverBg: "#136651",
			divider: "#2D514F",
		}),
	},
	{
		id: "xiaoman",
		category: "east",
		season: "summer",
		name: "小满",
		subtitle: "麦浪微黄 · 穗金",
		badge: "夏",
		colors: lightSkin({
			surface: "#FBF8EE",
			surfaceTop: "#FFFDF6",
			surfaceBottom: "#F3ECD8",
			surfaceAlt: "#F5EFDD",
			border: "#DDD0A8",
			textPrimary: "#312814",
			textMuted: "#6B5D38",
			hoverBg: "#EDE3C5",
			accentBg: "#9B6A12",
			accentHoverBg: "#81570D",
			divider: "#E6DBBC",
		}),
	},
	{
		id: "mangzhong",
		category: "east",
		season: "summer",
		name: "芒种",
		subtitle: "梅子青黄 · 深苔",
		badge: "夏",
		colors: darkSkin({
			surface: "#202A1E",
			surfaceTop: "#2B3828",
			surfaceBottom: "#171F16",
			surfaceAlt: "#151C14",
			border: "#4A5E44",
			textPrimary: "#F4F8F0",
			textMuted: "#B7C7B2",
			hoverBg: "#354632",
			accentBg: "#D8AE3E",
			accentHoverBg: "#C2982E",
			accentText: "#1E1706",
			divider: "#3E4F39",
		}),
	},
	{
		id: "xiazhi",
		category: "east",
		season: "summer",
		name: "夏至",
		subtitle: "菡萏映日 · 莲靛",
		badge: "夏",
		colors: darkSkin({
			surface: "#1C2438",
			surfaceTop: "#26314A",
			surfaceBottom: "#141A29",
			surfaceAlt: "#121826",
			border: "#415278",
			textPrimary: "#F5F6FB",
			textMuted: "#B3BED6",
			hoverBg: "#2F3D5C",
			accentBg: "#BD3F64",
			accentHoverBg: "#A13253",
			divider: "#354566",
		}),
	},
	{
		id: "xiaoshu",
		category: "east",
		season: "summer",
		name: "小暑",
		subtitle: "萤火竹影 · 墨竹",
		badge: "夏",
		colors: darkSkin({
			surface: "#172522",
			surfaceTop: "#20332F",
			surfaceBottom: "#111B19",
			surfaceAlt: "#0F1917",
			border: "#36574F",
			textPrimary: "#EFF9F5",
			textMuted: "#A5C4BC",
			hoverBg: "#28413B",
			accentBg: "#C7BA36",
			accentHoverBg: "#B0A329",
			accentText: "#1A1805",
			divider: "#2C4842",
		}),
	},
	{
		id: "dashu",
		category: "east",
		season: "summer",
		name: "大暑",
		subtitle: "蝉鸣碧池 · 清冽",
		badge: "夏",
		colors: lightSkin({
			surface: "#EEF8FA",
			surfaceTop: "#F6FDFF",
			surfaceBottom: "#DFF1F5",
			surfaceAlt: "#E4F4F7",
			border: "#A6D2DC",
			textPrimary: "#132E36",
			textMuted: "#3E6673",
			hoverBg: "#CEEAF0",
			accentBg: "#0E7490",
			accentHoverBg: "#0B5F77",
			divider: "#BCE0E8",
		}),
	},

	// ── 秋 Autumn (6) ──
	{
		id: "liqiu",
		category: "east",
		season: "autumn",
		name: "立秋",
		subtitle: "梧桐初凉 · 赭杏",
		badge: "秋",
		colors: lightSkin({
			surface: "#FAF5EE",
			surfaceTop: "#FFFBF6",
			surfaceBottom: "#F1E6D8",
			surfaceAlt: "#F4EBDF",
			border: "#DCC6AD",
			textPrimary: "#332518",
			textMuted: "#6E5742",
			hoverBg: "#EBDAC5",
			accentBg: "#A45A2A",
			accentHoverBg: "#8A4920",
			divider: "#E5D3BE",
		}),
	},
	{
		id: "chushu",
		category: "east",
		season: "autumn",
		name: "处暑",
		subtitle: "霁蓝云淡 · 澄空",
		badge: "秋",
		colors: lightSkin({
			surface: "#F1F5FB",
			surfaceTop: "#F8FAFF",
			surfaceBottom: "#E3ECF7",
			surfaceAlt: "#E8EFF9",
			border: "#B7C9E4",
			textPrimary: "#18273E",
			textMuted: "#4B6080",
			hoverBg: "#D7E4F5",
			accentBg: "#2E5EAA",
			accentHoverBg: "#244D8E",
			divider: "#C8D7EC",
		}),
	},
	{
		id: "bailu",
		category: "east",
		season: "autumn",
		name: "白露",
		subtitle: "蒹葭玉露 · 月白",
		badge: "秋",
		colors: lightSkin({
			surface: "#F4F6F8",
			surfaceTop: "#FAFCFE",
			surfaceBottom: "#E8EDF2",
			surfaceAlt: "#ECEFF3",
			border: "#C4CFD9",
			textPrimary: "#1E2933",
			textMuted: "#536473",
			hoverBg: "#DDE4EC",
			accentBg: "#3A6B7C",
			accentHoverBg: "#2E5766",
			divider: "#D1DBE4",
		}),
	},
	{
		id: "qiufen",
		category: "east",
		season: "autumn",
		name: "秋分",
		subtitle: "桂子丹枫 · 暖木",
		badge: "秋",
		colors: darkSkin({
			surface: "#2C211B",
			surfaceTop: "#3A2C24",
			surfaceBottom: "#201813",
			surfaceAlt: "#1E1612",
			border: "#684E3F",
			textPrimary: "#FDF6F0",
			textMuted: "#CFB9AA",
			hoverBg: "#49372D",
			accentBg: "#B35316",
			accentHoverBg: "#97430F",
			divider: "#554034",
		}),
	},
	{
		id: "hanlu",
		category: "east",
		season: "autumn",
		name: "寒露",
		subtitle: "菊黄霜叶 · 墨褐",
		badge: "秋",
		colors: darkSkin({
			surface: "#25211C",
			surfaceTop: "#322C25",
			surfaceBottom: "#1C1915",
			surfaceAlt: "#191613",
			border: "#594F42",
			textPrimary: "#FAF6EE",
			textMuted: "#C8BEB0",
			hoverBg: "#3F382F",
			accentBg: "#DDA737",
			accentHoverBg: "#C79227",
			accentText: "#1D1506",
			divider: "#4A4237",
		}),
	},
	{
		id: "shuangjiang",
		category: "east",
		season: "autumn",
		name: "霜降",
		subtitle: "柿红凝霜 · 素丹",
		badge: "秋",
		colors: lightSkin({
			surface: "#F8F4F2",
			surfaceTop: "#FFFCFB",
			surfaceBottom: "#EFE6E2",
			surfaceAlt: "#F2EAE6",
			border: "#D9C3BB",
			textPrimary: "#2F1E1A",
			textMuted: "#6B524C",
			hoverBg: "#EADBD5",
			accentBg: "#C04128",
			accentHoverBg: "#A3341E",
			divider: "#E3D1CA",
		}),
	},

	// ── 冬 Winter (6) ──
	{
		id: "lidong",
		category: "east",
		season: "winter",
		name: "立冬",
		subtitle: "玄冥松墨 · 寒青",
		badge: "冬",
		colors: darkSkin({
			surface: "#1B222A",
			surfaceTop: "#242E38",
			surfaceBottom: "#141920",
			surfaceAlt: "#12171D",
			border: "#3F4E5E",
			textPrimary: "#F0F5FA",
			textMuted: "#A9B8C7",
			hoverBg: "#2E3A47",
			accentBg: "#2F7B8F",
			accentHoverBg: "#256576",
			divider: "#344250",
		}),
	},
	{
		id: "xiaoxue",
		category: "east",
		season: "winter",
		name: "小雪",
		subtitle: "素雪寒梅 · 晴雪",
		badge: "冬",
		colors: lightSkin({
			surface: "#F3F6FA",
			surfaceTop: "#FAFDFE",
			surfaceBottom: "#E6EEF6",
			surfaceAlt: "#EBF1F8",
			border: "#C0CFE0",
			textPrimary: "#1B2636",
			textMuted: "#516278",
			hoverBg: "#DCE6F2",
			accentBg: "#B33951",
			accentHoverBg: "#962C41",
			divider: "#CEDAE8",
		}),
	},
	{
		id: "daxue",
		category: "east",
		season: "winter",
		name: "大雪",
		subtitle: "琼瑶冰蓝 · 霜夜",
		badge: "冬",
		colors: darkSkin({
			surface: "#182433",
			surfaceTop: "#213145",
			surfaceBottom: "#121B26",
			surfaceAlt: "#101822",
			border: "#3B5574",
			textPrimary: "#F2F7FC",
			textMuted: "#ADC2DA",
			hoverBg: "#2A3E57",
			accentBg: "#256DB8",
			accentHoverBg: "#1D599A",
			divider: "#314863",
		}),
	},
	{
		id: "dongzhi",
		category: "east",
		season: "winter",
		name: "冬至",
		subtitle: "岁寒朱砂 · 宫墙",
		badge: "冬",
		colors: darkSkin({
			surface: "#261A1D",
			surfaceTop: "#342327",
			surfaceBottom: "#1C1315",
			surfaceAlt: "#1A1113",
			border: "#613E45",
			textPrimary: "#FCF4F5",
			textMuted: "#CCAAB0",
			hoverBg: "#432D32",
			accentBg: "#C0392B",
			accentHoverBg: "#A32D21",
			divider: "#503339",
		}),
	},
	{
		id: "xiaohan",
		category: "east",
		season: "winter",
		name: "小寒",
		subtitle: "蜡梅疏影 · 玄金",
		badge: "冬",
		colors: darkSkin({
			surface: "#1E2026",
			surfaceTop: "#292C34",
			surfaceBottom: "#16181D",
			surfaceAlt: "#14161B",
			border: "#4B4F5C",
			textPrimary: "#F8F6F0",
			textMuted: "#BEB9AD",
			hoverBg: "#353944",
			accentBg: "#DFB246",
			accentHoverBg: "#C99D34",
			accentText: "#1E1608",
			divider: "#3D414D",
		}),
	},
	{
		id: "dahan",
		category: "east",
		season: "winter",
		name: "大寒",
		subtitle: "岁暮迎春 · 瑞绯",
		badge: "冬",
		colors: darkSkin({
			surface: "#231B22",
			surfaceTop: "#30242F",
			surfaceBottom: "#191319",
			surfaceAlt: "#171117",
			border: "#594356",
			textPrimary: "#FBF4F8",
			textMuted: "#C9B4C4",
			hoverBg: "#3F303D",
			accentBg: "#C44536",
			accentHoverBg: "#A6372A",
			divider: "#4A3848",
		}),
	},
];

/**
 * 西方风格：西方主流节日预设（独立分类，不与东方节气混排）。
 */
export const WEST_HOLIDAY_SKINS: readonly SkinPreset[] = [
	{
		id: "new_year",
		category: "west",
		name: "New Year",
		subtitle: "跨年午夜 · 香槟鎏金",
		badge: "✨",
		colors: darkSkin({
			surface: "#181B24",
			surfaceTop: "#232736",
			surfaceBottom: "#11131A",
			surfaceAlt: "#101218",
			border: "#574E37",
			textPrimary: "#FAF8F2",
			textMuted: "#C6BFA8",
			hoverBg: "#2E3345",
			accentBg: "#E3BA54",
			accentHoverBg: "#CFA53E",
			accentText: "#1A1407",
			divider: "#3B3930",
		}),
	},
	{
		id: "valentines",
		category: "west",
		name: "Valentine's",
		subtitle: "情人节 · 丝绒玫瑰",
		badge: "♥",
		colors: lightSkin({
			surface: "#FDF2F5",
			surfaceTop: "#FFF9FB",
			surfaceBottom: "#F8E4EA",
			surfaceAlt: "#FAE9EE",
			border: "#E6B8C6",
			textPrimary: "#3A1622",
			textMuted: "#7A4858",
			hoverBg: "#F4D5DF",
			accentBg: "#C82856",
			accentHoverBg: "#A91F47",
			divider: "#EFCBD6",
		}),
	},
	{
		id: "st_patricks",
		category: "west",
		name: "St. Patrick's",
		subtitle: "圣帕特里克 · 翡翠幸运草",
		badge: "☘",
		colors: darkSkin({
			surface: "#13291E",
			surfaceTop: "#1B3A2A",
			surfaceBottom: "#0D1E16",
			surfaceAlt: "#0C1B14",
			border: "#2E6648",
			textPrimary: "#F0FBF4",
			textMuted: "#A5CEB6",
			hoverBg: "#224B36",
			accentBg: "#197D42",
			accentHoverBg: "#136635",
			divider: "#26543C",
		}),
	},
	{
		id: "easter",
		category: "west",
		name: "Easter",
		subtitle: "复活节 · 薰衣草粉彩",
		badge: "✿",
		colors: lightSkin({
			surface: "#F6F3FC",
			surfaceTop: "#FCF9FF",
			surfaceBottom: "#ECE5F7",
			surfaceAlt: "#F0EBF9",
			border: "#CEC0E6",
			textPrimary: "#261B3B",
			textMuted: "#5F4F7D",
			hoverBg: "#E3D8F5",
			accentBg: "#6D4BC3",
			accentHoverBg: "#5A3BA8",
			divider: "#DDD2F0",
		}),
	},
	{
		id: "midsummer",
		category: "west",
		name: "Midsummer",
		subtitle: "北欧仲夏 · 晴空矢车菊",
		badge: "☀",
		colors: lightSkin({
			surface: "#F0F6FC",
			surfaceTop: "#F8FBFF",
			surfaceBottom: "#E1EEF9",
			surfaceAlt: "#E7F1FA",
			border: "#B2CDE8",
			textPrimary: "#152B44",
			textMuted: "#476585",
			hoverBg: "#D4E6F7",
			accentBg: "#1E66B8",
			accentHoverBg: "#175399",
			divider: "#C4DAEE",
		}),
	},
	{
		id: "independence",
		category: "west",
		name: "July 4th",
		subtitle: "盛夏星火 · 午夜海军蓝",
		badge: "★",
		colors: darkSkin({
			surface: "#182238",
			surfaceTop: "#22304F",
			surfaceBottom: "#12192A",
			surfaceAlt: "#101726",
			border: "#3F537D",
			textPrimary: "#F6F8FC",
			textMuted: "#B1C0DB",
			hoverBg: "#2B3C61",
			accentBg: "#C9303E",
			accentHoverBg: "#AD2431",
			divider: "#34466B",
		}),
	},
	{
		id: "oktoberfest",
		category: "west",
		name: "Oktoberfest",
		subtitle: "慕尼黑秋酿 · 橡木琥珀",
		badge: "❖",
		colors: darkSkin({
			surface: "#291F18",
			surfaceTop: "#382A20",
			surfaceBottom: "#1E1611",
			surfaceAlt: "#1B140F",
			border: "#634C3A",
			textPrimary: "#FCF6EE",
			textMuted: "#CDBBA8",
			hoverBg: "#463528",
			accentBg: "#DE9A33",
			accentHoverBg: "#C78624",
			accentText: "#1E1305",
			divider: "#523E2F",
		}),
	},
	{
		id: "halloween",
		category: "west",
		name: "Halloween",
		subtitle: "万圣节 · 南瓜幽夜紫",
		badge: "☾",
		colors: darkSkin({
			surface: "#1E162B",
			surfaceTop: "#2A1F3C",
			surfaceBottom: "#150F1F",
			surfaceAlt: "#130E1C",
			border: "#533C75",
			textPrimary: "#FBF5FF",
			textMuted: "#C2B2D9",
			hoverBg: "#37284F",
			accentBg: "#EB7B28",
			accentHoverBg: "#D66819",
			accentText: "#1E1005",
			divider: "#433160",
		}),
	},
	{
		id: "thanksgiving",
		category: "west",
		name: "Thanksgiving",
		subtitle: "感恩节 · 枫糖烤栗",
		badge: "🍁",
		colors: lightSkin({
			surface: "#FBF3EB",
			surfaceTop: "#FFF9F2",
			surfaceBottom: "#F3E4D5",
			surfaceAlt: "#F6E9DC",
			border: "#DFC1A6",
			textPrimary: "#362113",
			textMuted: "#73533C",
			hoverBg: "#EED8C2",
			accentBg: "#B34B1A",
			accentHoverBg: "#963C12",
			divider: "#E7CEB8",
		}),
	},
	{
		id: "christmas",
		category: "west",
		name: "Christmas",
		subtitle: "圣诞冬青 · 松针莓红",
		badge: "❄",
		colors: darkSkin({
			surface: "#172721",
			surfaceTop: "#20362E",
			surfaceBottom: "#101C18",
			surfaceAlt: "#0E1915",
			border: "#385E4F",
			textPrimary: "#F5FAF7",
			textMuted: "#AEC9BE",
			hoverBg: "#28453A",
			accentBg: "#C42F3B",
			accentHoverBg: "#A6232E",
			divider: "#2E4F43",
		}),
	},
];

export function getSkinsForCategory(category: SkinCategory, season: SolarSeason = "all"): readonly SkinPreset[] {
	if (category === "east") {
		if (season === "all") return EAST_SOLAR_TERM_SKINS;
		return EAST_SOLAR_TERM_SKINS.filter((s) => s.season === season);
	}
	if (category === "west") {
		return WEST_HOLIDAY_SKINS;
	}
	return [];
}

export function normalizeSkinCategory(raw: unknown): SkinCategory {
	if (raw === "east" || raw === "west" || raw === "default") return raw;
	return "default";
}

function findSkinPreset(category: "east" | "west", raw: unknown): SkinPreset {
	const list = category === "east" ? EAST_SOLAR_TERM_SKINS : WEST_HOLIDAY_SKINS;
	const fallbackId = category === "east" ? DEFAULT_EAST_SKIN_ID : DEFAULT_WEST_SKIN_ID;
	if (typeof raw === "string") {
		const match = list.find((s) => s.id === raw);
		if (match) return match;
	}
	return list.find((s) => s.id === fallbackId) ?? list[0];
}

export function normalizeSkinId(category: "east" | "west", raw: unknown): string {
	return findSkinPreset(category, raw).id;
}

export function resolveActiveSkinPreset(
	category: SkinCategory,
	eastSkinId: string,
	westSkinId: string,
): SkinPreset | null {
	if (category === "east") return findSkinPreset("east", eastSkinId);
	if (category === "west") return findSkinPreset("west", westSkinId);
	return null;
}

/**
 * Computes WCAG 2.1 contrast ratio between two #RRGGBB hex colors (used in unit tests to guarantee legibility).
 */
export function computeHexContrastRatio(hexA: string, hexB: string): number {
	const lum = (hex: string): number => {
		const clean = hex.replace(/^#/, "");
		const full = clean.length === 8 ? clean.slice(2) : clean;
		const r = parseInt(full.slice(0, 2), 16) / 255;
		const g = parseInt(full.slice(2, 4), 16) / 255;
		const b = parseInt(full.slice(4, 6), 16) / 255;
		const toLin = (c: number) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
		return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
	};
	const l1 = lum(hexA);
	const l2 = lum(hexB);
	const hi = Math.max(l1, l2);
	const lo = Math.min(l1, l2);
	return (hi + 0.05) / (lo + 0.05);
}
