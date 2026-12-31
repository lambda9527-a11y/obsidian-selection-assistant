import AppKit
import CoreGraphics
import Foundation

// MARK: - Scale Bounds

enum ScaleBounds {
    static let minToolbar = 80
    static let maxToolbar = 160
    static let minFont = 80
    static let maxFont = 180

    static func clampToolbar(_ v: Int) -> Int {
        let rounded = Int((Double(v) / 5.0).rounded()) * 5
        return HelperUtils.clamp(rounded, min: minToolbar, max: maxToolbar)
    }

    static func clampFont(_ v: Int) -> Int {
        let rounded = Int((Double(v) / 5.0).rounded()) * 5
        return HelperUtils.clamp(rounded, min: minFont, max: maxFont)
    }
}

// MARK: - Helper Utils

enum HelperUtils {
    static func clamp(_ value: Int, min lo: Int, max hi: Int) -> Int {
        if value > hi { return hi }
        if value < lo { return lo }
        return value
    }

    static func getString(_ dict: [String: Any], _ key: String, _ fallback: String = "") -> String {
        guard let raw = dict[key], !(raw is NSNull) else { return fallback }
        if let str = raw as? String { return str }
        if let num = raw as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return num.boolValue ? "true" : "false"
            }
            return num.stringValue
        }
        return String(describing: raw)
    }

    static func getOptionalString(_ dict: [String: Any], _ key: String) -> String? {
        guard let raw = dict[key], !(raw is NSNull) else { return nil }
        if let str = raw as? String { return str }
        if let num = raw as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return num.boolValue ? "true" : "false"
            }
            return num.stringValue
        }
        return String(describing: raw)
    }

    static func getBool(_ dict: [String: Any], _ key: String, _ fallback: Bool = false) -> Bool {
        guard let raw = dict[key], !(raw is NSNull) else { return fallback }
        if let num = raw as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return num.boolValue
            }
            return fallback
        }
        if let flag = raw as? Bool { return flag }
        if let str = raw as? String {
            switch str.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
            case "true": return true
            case "false": return false
            default: return fallback
            }
        }
        return fallback
    }

    static func getInt(_ dict: [String: Any], _ key: String, _ fallback: Int = 0) -> Int {
        guard let raw = dict[key], !(raw is NSNull) else { return fallback }
        if let num = raw as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return fallback
            }
            return num.intValue
        }
        if let value = raw as? Int { return value }
        if let str = raw as? String {
            let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
            if let parsed = Int(trimmed) { return parsed }
            if let parsedDouble = Double(trimmed), parsedDouble.isFinite {
                return Int(parsedDouble)
            }
        }
        return fallback
    }

    static func getStringList(_ value: Any?) -> [String]? {
        guard let value = value, !(value is NSNull), !(value is String) else { return nil }
        guard let seq = value as? [Any] else { return nil }
        var list: [String] = []
        list.reserveCapacity(seq.count)
        for item in seq {
            if item is NSNull { continue }
            if let s = item as? String {
                list.append(s)
            } else {
                list.append(String(describing: item))
            }
        }
        return list
    }

    static func containsChineseDominant(_ text: String) -> Bool {
        if text.isEmpty { return false }
        var cjk = 0
        var latin = 0
        var count = 0
        for scalar in text.utf16 {
            if count >= 300 { break }
            count += 1
            if scalar >= 0x4E00 && scalar <= 0x9FFF {
                cjk += 1
            } else if (scalar >= 0x41 && scalar <= 0x5A) || (scalar >= 0x61 && scalar <= 0x7A) {
                latin += 1
            }
        }
        return cjk > 0 && cjk * 2 >= latin
    }

    static func stripMarkdownForSpeech(_ raw: String) -> String {
        if raw.isEmpty { return "" }
        let normalized = raw
            .replacingOccurrences(of: "\r\n", with: "\n")
            .replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.split(separator: "\n", omittingEmptySubsequences: false)
        var out: [String] = []
        out.reserveCapacity(lines.count)
        for line in lines {
            var trimmed = String(line)
            while trimmed.hasPrefix(" ") || trimmed.hasPrefix("\t") {
                trimmed.removeFirst()
            }
            var hCount = 0
            var idx = trimmed.startIndex
            while idx < trimmed.endIndex && hCount < 6 && trimmed[idx] == "#" {
                hCount += 1
                idx = trimmed.index(after: idx)
            }
            if hCount > 0 && idx < trimmed.endIndex && trimmed[idx] == " " {
                trimmed = String(trimmed[trimmed.index(after: idx)...])
                while trimmed.hasPrefix(" ") {
                    trimmed.removeFirst()
                }
            } else if trimmed.hasPrefix("- ") ||
                      trimmed.hasPrefix("* ") ||
                      trimmed.hasPrefix("• ") ||
                      trimmed.hasPrefix("◦ ") {
                trimmed = String(trimmed.dropFirst(2))
            }
            let cleaned = trimmed
                .replacingOccurrences(of: "**", with: "")
                .replacingOccurrences(of: "`", with: "")
            out.append(cleaned)
        }
        return out.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    static func normalizeProcessName(_ name: String) -> String {
        var v = name.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if v.hasSuffix(".exe") {
            v = String(v.dropLast(4))
        } else if v.hasSuffix(".app") {
            v = String(v.dropLast(4))
        }
        return v
    }

    static func picturesFolderPath() -> String {
        return FileManager.default.urls(for: .picturesDirectory, in: .userDomainMask).first?.path
            ?? (NSHomeDirectory() + "/Pictures")
    }
}

// MARK: - Screen Coordinate Helpers

enum ScreenCoords {
    static var primaryHeight: CGFloat {
        for scr in NSScreen.screens {
            if abs(scr.frame.origin.x) < 0.5 && abs(scr.frame.origin.y) < 0.5 {
                return scr.frame.height
            }
        }
        return NSScreen.screens.first?.frame.height ?? 900
    }

    static func cgToAppKit(point: CGPoint) -> NSPoint {
        return NSPoint(x: point.x, y: primaryHeight - point.y)
    }

    static func appKitToCg(point: NSPoint) -> CGPoint {
        return CGPoint(x: point.x, y: primaryHeight - point.y)
    }

    static func cgToAppKit(rect: CGRect) -> NSRect {
        return NSRect(
            x: rect.origin.x,
            y: primaryHeight - rect.origin.y - rect.size.height,
            width: rect.size.width,
            height: rect.size.height
        )
    }

    static func screen(containingAppKitPoint pt: NSPoint) -> NSScreen {
        let screens = NSScreen.screens
        for scr in screens {
            if scr.frame.contains(pt) {
                return scr
            }
        }
        if let nearest = screens.min(by: { a, b in
            squaredDistance(from: pt, to: a.frame) < squaredDistance(from: pt, to: b.frame)
        }) {
            return nearest
        }
        return NSScreen.main ?? NSScreen()
    }

    static func clampOrigin(size: NSSize, preferred: NSPoint, screen: NSScreen, margin: CGFloat = 8) -> NSPoint {
        let visible = screen.visibleFrame
        let minX = visible.minX + margin
        let maxX = max(minX, visible.maxX - margin - size.width)
        let minY = visible.minY + margin
        let maxY = max(minY, visible.maxY - margin - size.height)

        let x = min(max(preferred.x, minX), maxX)
        let y = min(max(preferred.y, minY), maxY)
        return NSPoint(x: x.rounded(), y: y.rounded())
    }

    static func placeNearAnchor(
        size: NSSize,
        anchorCgRect: CGRect,
        preferAbove: Bool,
        gap: CGFloat = 8,
        margin: CGFloat = 8
    ) -> NSPoint {
        let akRect = cgToAppKit(rect: anchorCgRect)
        let centerPt = NSPoint(x: akRect.midX, y: akRect.midY)
        let scr = screen(containingAppKitPoint: centerPt)
        let visible = scr.visibleFrame

        let preferredX = akRect.midX - size.width * 0.5
        let aboveY = akRect.maxY + gap
        let belowY = akRect.minY - gap - size.height
        let fitsAbove = (aboveY + size.height) <= (visible.maxY - margin)
        let fitsBelow = belowY >= (visible.minY + margin)

        let chosenY: CGFloat
        if preferAbove {
            if fitsAbove {
                chosenY = aboveY
            } else if fitsBelow {
                chosenY = belowY
            } else {
                let spaceAbove = visible.maxY - akRect.maxY
                let spaceBelow = akRect.minY - visible.minY
                chosenY = spaceAbove >= spaceBelow ? aboveY : belowY
            }
        } else {
            if fitsBelow {
                chosenY = belowY
            } else if fitsAbove {
                chosenY = aboveY
            } else {
                let spaceAbove = visible.maxY - akRect.maxY
                let spaceBelow = akRect.minY - visible.minY
                chosenY = spaceBelow >= spaceAbove ? belowY : aboveY
            }
        }

        return clampOrigin(size: size, preferred: NSPoint(x: preferredX, y: chosenY), screen: scr, margin: margin)
    }

    private static func squaredDistance(from pt: NSPoint, to rect: NSRect) -> CGFloat {
        let cx = min(max(pt.x, rect.minX), rect.maxX)
        let cy = min(max(pt.y, rect.minY), rect.maxY)
        let dx = pt.x - cx
        let dy = pt.y - cy
        return dx * dx + dy * dy
    }
}

// MARK: - Language & Theme Models

struct LanguageOption {
    let code: String
    let label: String
}

struct ThemePalette {
    var surface: NSColor
    var surfaceTop: NSColor
    var surfaceBottom: NSColor
    var surfaceAlt: NSColor
    var border: NSColor
    var highlightTop: NSColor
    var textPrimary: NSColor
    var textMuted: NSColor
    var hoverBg: NSColor
    var accentBg: NSColor
    var accentTop: NSColor
    var accentHoverBg: NSColor
    var accentText: NSColor
    var dangerBg: NSColor
    var dangerText: NSColor
    var divider: NSColor
    var isDark: Bool
    var hasCustomSkin: Bool
    var skinId: String

    static func forTheme(_ theme: String) -> ThemePalette {
        let dark = theme.caseInsensitiveCompare("light") != .orderedSame
        if dark {
            return ThemePalette(
                surface: rgba(32, 35, 45),
                surfaceTop: rgba(42, 46, 58),
                surfaceBottom: rgba(25, 28, 36),
                surfaceAlt: rgba(22, 24, 31),
                border: rgba(74, 81, 102),
                highlightTop: rgba(255, 255, 255, 36),
                textPrimary: rgba(245, 247, 250),
                textMuted: rgba(160, 168, 182),
                hoverBg: rgba(52, 57, 73),
                accentBg: rgba(46, 114, 232),
                accentTop: rgba(79, 146, 252),
                accentHoverBg: rgba(37, 99, 224),
                accentText: rgba(255, 255, 255),
                dangerBg: rgba(220, 38, 38),
                dangerText: rgba(255, 255, 255),
                divider: rgba(60, 66, 84),
                isDark: true,
                hasCustomSkin: false,
                skinId: "default"
            )
        } else {
            return ThemePalette(
                surface: rgba(252, 253, 255),
                surfaceTop: rgba(255, 255, 255),
                surfaceBottom: rgba(243, 246, 251),
                surfaceAlt: rgba(246, 248, 252),
                border: rgba(202, 210, 224),
                highlightTop: rgba(255, 255, 255, 220),
                textPrimary: rgba(17, 24, 39),
                textMuted: rgba(100, 110, 126),
                hoverBg: rgba(234, 240, 248),
                accentBg: rgba(37, 99, 235),
                accentTop: rgba(58, 128, 248),
                accentHoverBg: rgba(29, 78, 216),
                accentText: rgba(255, 255, 255),
                dangerBg: rgba(220, 38, 38),
                dangerText: rgba(255, 255, 255),
                divider: rgba(224, 229, 238),
                isDark: false,
                hasCustomSkin: false,
                skinId: "default"
            )
        }
    }

    static func fromSkinDictionary(
        _ raw: [String: Any]?,
        skinId: String,
        fallbackTheme: String
    ) -> ThemePalette {
        guard let raw = raw, !raw.isEmpty,
              !skinId.isEmpty,
              skinId.caseInsensitiveCompare("default") != .orderedSame else {
            return forTheme(fallbackTheme)
        }

        let defaultDark = fallbackTheme.caseInsensitiveCompare("light") != .orderedSame
        let isDark = HelperUtils.getBool(raw, "isDark", defaultDark)
        var p = forTheme(isDark ? "dark" : "light")
        p.isDark = isDark
        p.hasCustomSkin = true
        p.skinId = skinId

        p.surface = readColor(raw, "surface", fallback: p.surface, allowAlpha: false)
        p.surfaceTop = readColor(raw, "surfaceTop", fallback: p.surfaceTop, allowAlpha: false)
        p.surfaceBottom = readColor(raw, "surfaceBottom", fallback: p.surfaceBottom, allowAlpha: false)
        p.surfaceAlt = readColor(raw, "surfaceAlt", fallback: p.surfaceAlt, allowAlpha: false)
        p.border = readColor(raw, "border", fallback: p.border, allowAlpha: false)
        p.highlightTop = readColor(raw, "highlightTop", fallback: p.highlightTop, allowAlpha: true)
        p.textPrimary = readColor(raw, "textPrimary", fallback: p.textPrimary, allowAlpha: false)
        p.textMuted = readColor(raw, "textMuted", fallback: p.textMuted, allowAlpha: false)
        p.hoverBg = readColor(raw, "hoverBg", fallback: p.hoverBg, allowAlpha: false)
        p.accentBg = readColor(raw, "accentBg", fallback: p.accentBg, allowAlpha: false)
        p.accentHoverBg = readColor(raw, "accentHoverBg", fallback: p.accentHoverBg, allowAlpha: false)
        p.accentTop = readColor(raw, "accentTop", fallback: blendTowardsWhite(p.accentBg, amount: 0.16), allowAlpha: false)
        p.accentText = readColor(raw, "accentText", fallback: p.accentText, allowAlpha: false)
        p.dangerBg = readColor(raw, "dangerBg", fallback: p.dangerBg, allowAlpha: false)
        p.dangerText = readColor(raw, "dangerText", fallback: p.dangerText, allowAlpha: false)
        p.divider = readColor(raw, "divider", fallback: p.divider, allowAlpha: false)
        return p
    }

    static func tryParseHexColor(_ hex: String) -> NSColor? {
        var s = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if s.isEmpty { return nil }
        if s.hasPrefix("#") {
            s.removeFirst()
        }
        guard s.count == 3 || s.count == 6 || s.count == 8 else { return nil }
        guard let value = UInt64(s, radix: 16) else { return nil }

        switch s.count {
        case 3:
            let r = Int((value >> 8) & 0xF) * 17
            let g = Int((value >> 4) & 0xF) * 17
            let b = Int(value & 0xF) * 17
            return rgba(r, g, b, 255)
        case 6:
            let r = Int((value >> 16) & 0xFF)
            let g = Int((value >> 8) & 0xFF)
            let b = Int(value & 0xFF)
            return rgba(r, g, b, 255)
        case 8:
            let a = Int((value >> 24) & 0xFF)
            let r = Int((value >> 16) & 0xFF)
            let g = Int((value >> 8) & 0xFF)
            let b = Int(value & 0xFF)
            return rgba(r, g, b, a)
        default:
            return nil
        }
    }

    static func blendTowardsWhite(_ color: NSColor, amount: CGFloat) -> NSColor {
        let srgb = color.usingColorSpace(.sRGB) ?? color
        let t = min(max(amount, 0), 1)
        let r = min(1, srgb.redComponent + (1 - srgb.redComponent) * t)
        let g = min(1, srgb.greenComponent + (1 - srgb.greenComponent) * t)
        let b = min(1, srgb.blueComponent + (1 - srgb.blueComponent) * t)
        return NSColor(srgbRed: r, green: g, blue: b, alpha: srgb.alphaComponent)
    }

    private static func readColor(
        _ raw: [String: Any],
        _ key: String,
        fallback: NSColor,
        allowAlpha: Bool
    ) -> NSColor {
        guard let hex = HelperUtils.getOptionalString(raw, key),
              let parsed = tryParseHexColor(hex) else {
            return fallback
        }
        if allowAlpha {
            return parsed
        }
        let srgb = parsed.usingColorSpace(.sRGB) ?? parsed
        return NSColor(srgbRed: srgb.redComponent, green: srgb.greenComponent, blue: srgb.blueComponent, alpha: 1.0)
    }

    private static func rgba(_ r: Int, _ g: Int, _ b: Int, _ a: Int = 255) -> NSColor {
        return NSColor(
            srgbRed: CGFloat(r) / 255.0,
            green: CGFloat(g) / 255.0,
            blue: CGFloat(b) / 255.0,
            alpha: CGFloat(a) / 255.0
        )
    }
}

// MARK: - TTS Models

struct SherpaTtsSpec {
    var enabled: Bool = false
    var modelId: String = ""
    var runtimeDir: String = ""
    var family: String = "kokoro"
    var modelPath: String = ""
    var voicesPath: String = ""
    var tokensPath: String = ""
    var dataDir: String = ""
    var lexiconPath: String = ""
    var vocoderPath: String = ""
    var ruleFsts: String = ""
    var ruleFars: String = ""
    var speakerId: Int = -1
    var zhSpeakerId: Int = 0
    var enSpeakerId: Int = 0
    var threads: Int = 2
    var idleUnloadSec: Int = 300

    var isRunnable: Bool {
        let fm = FileManager.default
        return enabled &&
            !runtimeDir.isEmpty &&
            !modelPath.isEmpty &&
            !tokensPath.isEmpty &&
            fm.fileExists(atPath: modelPath) &&
            fm.fileExists(atPath: tokensPath)
    }

    func computeCacheKey() -> String {
        return [
            runtimeDir,
            family,
            modelPath,
            voicesPath,
            tokensPath,
            dataDir,
            lexiconPath,
            vocoderPath,
            ruleFsts,
            ruleFars,
            String(threads)
        ].joined(separator: "|")
    }

    static func fromDictionary(_ dict: [String: Any]?) -> SherpaTtsSpec {
        guard let dict = dict, HelperUtils.getBool(dict, "enabled", false) else {
            return SherpaTtsSpec()
        }
        return SherpaTtsSpec(
            enabled: true,
            modelId: HelperUtils.getString(dict, "modelId", ""),
            runtimeDir: HelperUtils.getString(dict, "runtimeDir", ""),
            family: HelperUtils.getString(dict, "family", "vits"),
            modelPath: HelperUtils.getString(dict, "modelPath", ""),
            voicesPath: HelperUtils.getString(dict, "voicesPath", ""),
            tokensPath: HelperUtils.getString(dict, "tokensPath", ""),
            dataDir: HelperUtils.getString(dict, "dataDir", ""),
            lexiconPath: HelperUtils.getString(dict, "lexiconPath", ""),
            vocoderPath: HelperUtils.getString(dict, "vocoderPath", ""),
            ruleFsts: HelperUtils.getString(dict, "ruleFsts", ""),
            ruleFars: HelperUtils.getString(dict, "ruleFars", ""),
            speakerId: HelperUtils.getInt(dict, "speakerId", -1),
            zhSpeakerId: HelperUtils.getInt(dict, "zhSpeakerId", 0),
            enSpeakerId: HelperUtils.getInt(dict, "enSpeakerId", 0),
            threads: HelperUtils.getInt(dict, "threads", 2),
            idleUnloadSec: HelperUtils.getInt(dict, "idleUnloadSec", 300)
        )
    }
}

struct SherpaStatusInfo {
    var ready: Bool = false
    var loaded: Bool = false
    var modelId: String = ""
    var numSpeakers: Int = 0
    var sampleRate: Int = 0
    var error: String = ""
}

struct VoiceDescriptor {
    let name: String
    let culture: String
    let gender: String
}

// MARK: - Selection Token

final class SelectionToken {
    let tokenId: String
    let pid: pid_t
    let processName: String
    let trigger: String
    let strategy: String
    let editability: String
    let anchorCgRect: CGRect
    let downCgPt: CGPoint
    let upCgPt: CGPoint
    let isObsidian: Bool
    let createdAt: Date
    var consumedForAction: Bool
    var replaceInFlight: Bool
    var consumedForReplace: Bool
    var invalidated: Bool

    init(
        tokenId: String = UUID().uuidString.replacingOccurrences(of: "-", with: ""),
        pid: pid_t,
        processName: String,
        trigger: String,
        strategy: String,
        editability: String,
        anchorCgRect: CGRect,
        downCgPt: CGPoint,
        upCgPt: CGPoint,
        isObsidian: Bool,
        createdAt: Date = Date(),
        consumedForAction: Bool = false,
        replaceInFlight: Bool = false,
        consumedForReplace: Bool = false,
        invalidated: Bool = false
    ) {
        self.tokenId = tokenId
        self.pid = pid
        self.processName = processName
        self.trigger = trigger
        self.strategy = strategy
        self.editability = editability
        self.anchorCgRect = anchorCgRect
        self.downCgPt = downCgPt
        self.upCgPt = upCgPt
        self.isObsidian = isObsidian
        self.createdAt = createdAt
        self.consumedForAction = consumedForAction
        self.replaceInFlight = replaceInFlight
        self.consumedForReplace = consumedForReplace
        self.invalidated = invalidated
    }

    func isExpired(ttlSeconds: TimeInterval = 120) -> Bool {
        return Date().timeIntervalSince(createdAt) > ttlSeconds
    }
}

// MARK: - Pill Display Mode

enum PillDisplayMode {
    case standard
    case contextless
    case selectAllCompact
}

// MARK: - Helper Config

struct HelperConfig {
    var enabled: Bool = true
    var dragEnabled: Bool = true
    var dblClickEnabled: Bool = true
    var compatFallbackEnabled: Bool = true
    var ttsVoice: String = "auto"
    var ttsRate: Int = 0
    var ttsVolume: Int = 100
    var toolbarScale: Int = 100
    var translationFontScale: Int = 100
    var toolbarFontBold: Bool = true
    var toolbarTextColor: String = ""
    var toolbarOrder: [String] = [
        "translate", "copy", "screenshot", "explain",
        "speak", "summary", "optimize_prompt", "screenshot_translate"
    ]
    var toolbarHoverEnabled: Bool = true
    var toolbarHoverMap: [String: String] = [
        "translate": "speak",
        "explain": "summary",
        "copy": "optimize_prompt",
        "screenshot": "screenshot_translate"
    ]
    var screenshotSaveDir: String = ""
    var screenshotWindowFocusEnabled: Bool = true
    var screenshotHotkey: String = "Ctrl+Shift+A"
    var screenshotHotkeyCtrl: Bool = true
    var screenshotHotkeyAlt: Bool = false
    var screenshotHotkeyShift: Bool = true
    var screenshotHotkeyWin: Bool = false
    var screenshotHotkeyVk: Int = 0x41
    var screenshotHotkeyDirectCapture: Bool = false
    var screenshotTranslateEngine: String = "local_ocr"
    var screenshotOcrLanguage: String = "auto"
    var screenshotTranslateSaveImage: Bool = false
    var screenshotTranslateHotkey: String = ""
    var screenshotTranslateHotkeyCtrl: Bool = false
    var screenshotTranslateHotkeyAlt: Bool = false
    var screenshotTranslateHotkeyShift: Bool = false
    var screenshotTranslateHotkeyWin: Bool = false
    var screenshotTranslateHotkeyVk: Int = 0
    var primaryTargetLanguage: String = "zh-Hans"
    var secondaryTargetLanguage: String = "en"
    var altRightClickToolbarEnabled: Bool = true
    var selectAllToolbarEnabled: Bool = true
    var theme: String = "dark"
    var skinId: String = "default"
    var activePalette: ThemePalette? = nil
    var blacklist: Set<String>
    var terminals: Set<String>
    var languages: [LanguageOption]

    init() {
        blacklist = Set([
            // Cross-platform & Windows
            "1password", "keepass", "keepassxc", "bitwarden", "enpass", "dashlane",
            "roboform", "mstsc", "credentialuibroker", "lockapp", "logonui", "consent",
            // macOS password managers, auth & lock UI
            "1password 7", "1password 8", "1password helper", "keychain access",
            "securityagent", "screensaverengine", "loginwindow", "macpass",
            "secrets", "lastpass", "nordpass", "authy"
        ])

        terminals = Set([
            // Cross-platform & Windows
            "windowsterminal", "wt", "cmd", "powershell", "pwsh", "conhost", "openconsole",
            "wsl", "wslg", "bash", "mintty", "alacritty", "wezterm-gui", "hyper", "tabby",
            "putty", "termius", "herdr", "mobaxterm", "xshell", "securecrt", "kitty",
            // macOS terminals
            "terminal", "iterm2", "iterm", "wezterm", "ghostty", "warp", "rio", "zellij", "tmux",
            "cmux", "zsh", "fish"
        ])

        languages = [
            LanguageOption(code: "zh-Hans", label: "简体中文"),
            LanguageOption(code: "en", label: "English"),
            LanguageOption(code: "zh-Hant", label: "繁體中文"),
            LanguageOption(code: "ja", label: "日本語"),
            LanguageOption(code: "ko", label: "한국어"),
            LanguageOption(code: "fr", label: "Français"),
            LanguageOption(code: "de", label: "Deutsch"),
            LanguageOption(code: "es", label: "Español")
        ]
    }

    mutating func apply(from dict: [String: Any]) {
        enabled = HelperUtils.getBool(dict, "enabled", enabled)
        dragEnabled = HelperUtils.getBool(dict, "dragEnabled", dragEnabled)
        dblClickEnabled = HelperUtils.getBool(dict, "dblClickEnabled", dblClickEnabled)
        compatFallbackEnabled = HelperUtils.getBool(dict, "compatFallbackEnabled", compatFallbackEnabled)
        ttsVoice = HelperUtils.getString(dict, "ttsVoice", ttsVoice)
        ttsRate = HelperUtils.getInt(dict, "ttsRate", ttsRate)
        ttsVolume = HelperUtils.getInt(dict, "ttsVolume", ttsVolume)
        toolbarScale = ScaleBounds.clampToolbar(HelperUtils.getInt(dict, "toolbarScale", toolbarScale))
        translationFontScale = ScaleBounds.clampFont(HelperUtils.getInt(dict, "translationFontScale", translationFontScale))
        toolbarFontBold = HelperUtils.getBool(dict, "toolbarFontBold", toolbarFontBold)
        toolbarTextColor = HelperUtils.getString(dict, "toolbarTextColor", toolbarTextColor)

        if let rawOrder = HelperUtils.getStringList(dict["toolbarOrder"]) {
            var seen = Set<String>()
            var cleaned: [String] = []
            for item in rawOrder {
                let id = item.trimmingCharacters(in: .whitespacesAndNewlines)
                if !id.isEmpty && !seen.contains(id) {
                    seen.insert(id)
                    cleaned.append(id)
                }
            }
            if !cleaned.isEmpty {
                toolbarOrder = cleaned
            }
        }

        toolbarHoverEnabled = HelperUtils.getBool(dict, "toolbarHoverEnabled", toolbarHoverEnabled)
        if let rawHover = dict["toolbarHoverMap"] as? [String: Any] {
            var nextMap: [String: String] = [:]
            for (k, v) in rawHover {
                let key = k.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !key.isEmpty, !(v is NSNull) else { continue }
                let val = (v as? String ?? String(describing: v)).trimmingCharacters(in: .whitespacesAndNewlines)
                if !val.isEmpty {
                    nextMap[key] = val
                }
            }
            toolbarHoverMap = nextMap
        }

        screenshotSaveDir = HelperUtils.getString(dict, "screenshotSaveDir", screenshotSaveDir)
        screenshotWindowFocusEnabled = HelperUtils.getBool(dict, "screenshotWindowFocusEnabled", screenshotWindowFocusEnabled)
        screenshotHotkey = HelperUtils.getString(dict, "screenshotHotkey", screenshotHotkey)
        screenshotHotkeyCtrl = HelperUtils.getBool(dict, "screenshotHotkeyCtrl", screenshotHotkeyCtrl)
        screenshotHotkeyAlt = HelperUtils.getBool(dict, "screenshotHotkeyAlt", screenshotHotkeyAlt)
        screenshotHotkeyShift = HelperUtils.getBool(dict, "screenshotHotkeyShift", screenshotHotkeyShift)
        screenshotHotkeyWin = HelperUtils.getBool(dict, "screenshotHotkeyWin", screenshotHotkeyWin)
        screenshotHotkeyVk = HelperUtils.getInt(dict, "screenshotHotkeyVk", screenshotHotkeyVk)
        screenshotHotkeyDirectCapture = HelperUtils.getBool(dict, "screenshotHotkeyDirectCapture", screenshotHotkeyDirectCapture)
        screenshotTranslateEngine = HelperUtils.getString(dict, "screenshotTranslateEngine", screenshotTranslateEngine)
        screenshotOcrLanguage = HelperUtils.getString(dict, "screenshotOcrLanguage", screenshotOcrLanguage)
        screenshotTranslateSaveImage = HelperUtils.getBool(dict, "screenshotTranslateSaveImage", screenshotTranslateSaveImage)
        screenshotTranslateHotkey = HelperUtils.getString(dict, "screenshotTranslateHotkey", screenshotTranslateHotkey)
        screenshotTranslateHotkeyCtrl = HelperUtils.getBool(dict, "screenshotTranslateHotkeyCtrl", screenshotTranslateHotkeyCtrl)
        screenshotTranslateHotkeyAlt = HelperUtils.getBool(dict, "screenshotTranslateHotkeyAlt", screenshotTranslateHotkeyAlt)
        screenshotTranslateHotkeyShift = HelperUtils.getBool(dict, "screenshotTranslateHotkeyShift", screenshotTranslateHotkeyShift)
        screenshotTranslateHotkeyWin = HelperUtils.getBool(dict, "screenshotTranslateHotkeyWin", screenshotTranslateHotkeyWin)
        screenshotTranslateHotkeyVk = HelperUtils.getInt(dict, "screenshotTranslateHotkeyVk", screenshotTranslateHotkeyVk)
        primaryTargetLanguage = HelperUtils.getString(dict, "primaryTargetLanguage", primaryTargetLanguage)
        secondaryTargetLanguage = HelperUtils.getString(dict, "secondaryTargetLanguage", secondaryTargetLanguage)
        altRightClickToolbarEnabled = HelperUtils.getBool(dict, "altRightClickToolbarEnabled", altRightClickToolbarEnabled)
        selectAllToolbarEnabled = HelperUtils.getBool(dict, "selectAllToolbarEnabled", selectAllToolbarEnabled)
        theme = HelperUtils.getString(dict, "theme", theme)
        skinId = HelperUtils.getString(dict, "skinId", "default")
        let skinPaletteDict = dict["skinPalette"] as? [String: Any]
        activePalette = ThemePalette.fromSkinDictionary(skinPaletteDict, skinId: skinId, fallbackTheme: theme)

        if let rawBlacklist = HelperUtils.getStringList(dict["blacklist"]) {
            blacklist = Set(rawBlacklist.map { HelperUtils.normalizeProcessName($0) }.filter { !$0.isEmpty })
        }
        if let rawTerminals = HelperUtils.getStringList(dict["terminals"]) {
            terminals = Set(rawTerminals.map { HelperUtils.normalizeProcessName($0) }.filter { !$0.isEmpty })
        }
        if let rawLangs = dict["languages"] as? [Any] {
            var parsed: [LanguageOption] = []
            for entry in rawLangs {
                guard let item = entry as? [String: Any] else { continue }
                let code = HelperUtils.getString(item, "code", "")
                let label = HelperUtils.getString(item, "label", code)
                if !code.isEmpty {
                    parsed.append(LanguageOption(code: code, label: label))
                }
            }
            if !parsed.isEmpty {
                languages = parsed
            }
        }
    }
}

// MARK: - NDJSON Stdout Emitter

final class NdjsonEmitter {
    private let queue = DispatchQueue(label: "sa.ndjson.emit")
    private var stopping = false
    private var brokenPipe = false

    func emit(_ payload: [String: Any]) {
        guard JSONSerialization.isValidJSONObject(payload),
              var data = try? JSONSerialization.data(withJSONObject: payload, options: []) else {
            return
        }
        data.append(0x0A) // '\n'
        queue.async { [weak self] in
            guard let self = self, !self.stopping, !self.brokenPipe else { return }
            self.writeAllToStdout(data)
        }
    }

    func flushAndStop(timeoutSeconds: Double = 0.6) {
        let sem = DispatchSemaphore(value: 0)
        queue.async { [weak self] in
            self?.stopping = true
            sem.signal()
        }
        _ = sem.wait(timeout: .now() + max(0.05, timeoutSeconds))
    }

    func emitDiagnostic(
        event: String,
        reason: String = "",
        processName: String = "",
        trigger: String = "none",
        strategy: String = "none",
        editability: String = "unknown"
    ) {
        let ms = Int64(Date().timeIntervalSince1970 * 1000.0)
        let msg: [String: Any] = [
            "type": "diagnostic",
            "timestamp": ms,
            "event": event,
            "reason": reason,
            "processName": processName,
            "trigger": trigger,
            "strategy": strategy,
            "editability": editability
        ]
        emit(msg)
    }

    private func writeAllToStdout(_ data: Data) {
        data.withUnsafeBytes { rawBuf in
            guard let base = rawBuf.baseAddress else { return }
            var offset = 0
            let total = rawBuf.count
            while offset < total {
                let written = write(STDOUT_FILENO, base.advanced(by: offset), total - offset)
                if written > 0 {
                    offset += written
                } else if written < 0 && errno == EINTR {
                    continue
                } else {
                    brokenPipe = true
                    break
                }
            }
        }
    }
}
