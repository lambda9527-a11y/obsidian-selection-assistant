import AppKit
import ApplicationServices
import Carbon
import CoreGraphics
import Foundation

// MARK: - Frontmost Application Info

struct FrontmostAppInfo {
    let pid: pid_t
    let processName: String
    let nameVariants: [String]
    let bundleId: String
    let isObsidian: Bool
}

// MARK: - System Privacy & Process Guards

enum MacSystemGuards {
    private static let alwaysBlacklistedNames: Set<String> = [
        "securityagent",
        "coreautha",
        "userauthentication",
        "loginwindow",
        "keychain access",
        "passwords",
    ]

    static func isWorkstationLocked() -> Bool {
        guard let rawDict = CGSessionCopyCurrentDictionary() as? [String: Any] else {
            return false
        }
        if let locked = rawDict["CGSSessionScreenIsLocked"] as? Bool {
            return locked
        }
        if let lockedNum = rawDict["CGSSessionScreenIsLocked"] as? NSNumber {
            return lockedNum.boolValue
        }
        return false
    }

    static func isAccessibilityTrusted(prompt: Bool = false) -> Bool {
        if prompt {
            let key = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
            let opts = [key: true] as CFDictionary
            return AXIsProcessTrustedWithOptions(opts)
        }
        return AXIsProcessTrusted()
    }

    @discardableResult
    static func requestAccessibilityAndOpenSettings(openSystemSettings: Bool) -> Bool {
        let trusted = isAccessibilityTrusted(prompt: true)
        if !trusted && openSystemSettings {
            let openBlock = {
                if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") {
                    NSWorkspace.shared.open(url)
                }
            }
            if Thread.isMainThread {
                openBlock()
            } else {
                DispatchQueue.main.async(execute: openBlock)
            }
        }
        return trusted
    }

    static func isScreenCaptureTrusted() -> Bool {
        return CGPreflightScreenCaptureAccess()
    }

    static func frontmostApp(obsidianPid: pid_t) -> FrontmostAppInfo? {
        guard let running = NSWorkspace.shared.frontmostApplication else {
            return nil
        }
        let pid = running.processIdentifier
        let bundleId = (running.bundleIdentifier ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var rawVariants: [String] = []
        if let loc = running.localizedName, !loc.isEmpty {
            rawVariants.append(loc)
        }
        if let execName = running.executableURL?.deletingPathExtension().lastPathComponent, !execName.isEmpty {
            rawVariants.append(execName)
        }
        if let bundleName = running.bundleURL?.deletingPathExtension().lastPathComponent, !bundleName.isEmpty {
            rawVariants.append(bundleName)
        }
        if !bundleId.isEmpty {
            rawVariants.append(bundleId)
            if let lastPart = bundleId.split(separator: ".").last {
                rawVariants.append(String(lastPart))
            }
        }

        var variants: [String] = []
        var seen = Set<String>()
        for raw in rawVariants {
            let norm = HelperUtils.normalizeProcessName(raw)
            if !norm.isEmpty && seen.insert(norm).inserted {
                variants.append(norm)
            }
            let lower = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            if !lower.isEmpty && seen.insert(lower).inserted {
                variants.append(lower)
            }
        }

        let primaryName: String
        if let loc = running.localizedName, !loc.isEmpty {
            primaryName = HelperUtils.normalizeProcessName(loc)
        } else if let first = variants.first {
            primaryName = first
        } else {
            primaryName = ""
        }

        let lowerBundle = bundleId.lowercased()
        let isObsidian = (obsidianPid > 0 && pid == obsidianPid)
            || lowerBundle == "md.obsidian"
            || lowerBundle.hasSuffix(".obsidian")
            || variants.contains("obsidian")

        return FrontmostAppInfo(
            pid: pid,
            processName: primaryName,
            nameVariants: variants,
            bundleId: bundleId,
            isObsidian: isObsidian
        )
    }

    static func isBlacklisted(_ config: HelperConfig, app: FrontmostAppInfo) -> Bool {
        for variant in app.nameVariants {
            let lower = variant.lowercased()
            if alwaysBlacklistedNames.contains(lower) {
                return true
            }
            if config.blacklist.contains(lower) {
                return true
            }
        }
        let lowerProc = app.processName.lowercased()
        if !lowerProc.isEmpty && (alwaysBlacklistedNames.contains(lowerProc) || config.blacklist.contains(lowerProc)) {
            return true
        }
        let lowerBundle = app.bundleId.lowercased()
        if !lowerBundle.isEmpty {
            if config.blacklist.contains(lowerBundle) || alwaysBlacklistedNames.contains(lowerBundle) {
                return true
            }
            if let last = lowerBundle.split(separator: ".").last {
                let lastStr = String(last)
                if alwaysBlacklistedNames.contains(lastStr) || config.blacklist.contains(lastStr) {
                    return true
                }
            }
        }
        return false
    }

    static func isTerminal(_ config: HelperConfig, app: FrontmostAppInfo) -> Bool {
        for variant in app.nameVariants {
            if config.terminals.contains(variant.lowercased()) {
                return true
            }
        }
        let lowerProc = app.processName.lowercased()
        if !lowerProc.isEmpty && config.terminals.contains(lowerProc) {
            return true
        }
        let lowerBundle = app.bundleId.lowercased()
        if !lowerBundle.isEmpty {
            if config.terminals.contains(lowerBundle) {
                return true
            }
            if let last = lowerBundle.split(separator: ".").last, config.terminals.contains(String(last)) {
                return true
            }
        }
        return false
    }

    static func bringAppToForeground(pid: pid_t) {
        guard pid > 0, let app = NSRunningApplication(processIdentifier: pid) else { return }
        if #available(macOS 14.0, *) {
            app.activate(options: [.activateAllWindows])
        } else {
            app.activate(options: [.activateAllWindows, .activateIgnoringOtherApps])
        }
    }
}

// MARK: - Global Carbon Hotkey Manager

final class HotkeyManager {
    private static let hotkeySignature: OSType = 0x5341484B // 'SAHK'
    private static let screenshotHotkeyID: UInt32 = 1
    private static let screenshotTranslateHotkeyID: UInt32 = 2

    private static let vkToCarbonMap: [Int: UInt32] = [
        // Letters A-Z
        0x41: UInt32(kVK_ANSI_A), 0x42: UInt32(kVK_ANSI_B), 0x43: UInt32(kVK_ANSI_C),
        0x44: UInt32(kVK_ANSI_D), 0x45: UInt32(kVK_ANSI_E), 0x46: UInt32(kVK_ANSI_F),
        0x47: UInt32(kVK_ANSI_G), 0x48: UInt32(kVK_ANSI_H), 0x49: UInt32(kVK_ANSI_I),
        0x4A: UInt32(kVK_ANSI_J), 0x4B: UInt32(kVK_ANSI_K), 0x4C: UInt32(kVK_ANSI_L),
        0x4D: UInt32(kVK_ANSI_M), 0x4E: UInt32(kVK_ANSI_N), 0x4F: UInt32(kVK_ANSI_O),
        0x50: UInt32(kVK_ANSI_P), 0x51: UInt32(kVK_ANSI_Q), 0x52: UInt32(kVK_ANSI_R),
        0x53: UInt32(kVK_ANSI_S), 0x54: UInt32(kVK_ANSI_T), 0x55: UInt32(kVK_ANSI_U),
        0x56: UInt32(kVK_ANSI_V), 0x57: UInt32(kVK_ANSI_W), 0x58: UInt32(kVK_ANSI_X),
        0x59: UInt32(kVK_ANSI_Y), 0x5A: UInt32(kVK_ANSI_Z),
        // Digits 0-9
        0x30: UInt32(kVK_ANSI_0), 0x31: UInt32(kVK_ANSI_1), 0x32: UInt32(kVK_ANSI_2),
        0x33: UInt32(kVK_ANSI_3), 0x34: UInt32(kVK_ANSI_4), 0x35: UInt32(kVK_ANSI_5),
        0x36: UInt32(kVK_ANSI_6), 0x37: UInt32(kVK_ANSI_7), 0x38: UInt32(kVK_ANSI_8),
        0x39: UInt32(kVK_ANSI_9),
        // Function keys F1-F12
        0x70: UInt32(kVK_F1), 0x71: UInt32(kVK_F2), 0x72: UInt32(kVK_F3),
        0x73: UInt32(kVK_F4), 0x74: UInt32(kVK_F5), 0x75: UInt32(kVK_F6),
        0x76: UInt32(kVK_F7), 0x77: UInt32(kVK_F8), 0x78: UInt32(kVK_F9),
        0x79: UInt32(kVK_F10), 0x7A: UInt32(kVK_F11), 0x7B: UInt32(kVK_F12),
        // Special keys
        0x20: UInt32(kVK_Space),
        0x09: UInt32(kVK_Tab),
        0x24: UInt32(kVK_Home),
        0x23: UInt32(kVK_End),
        0x21: UInt32(kVK_PageUp),
        0x22: UInt32(kVK_PageDown),
        0xC0: UInt32(kVK_ANSI_Grave),
        0x2C: UInt32(kVK_F13),
    ]

    var onScreenshotHotkey: (() -> Void)?
    var onScreenshotTranslateHotkey: (() -> Void)?
    private(set) var isActive: Bool = false

    private var eventHandlerRef: EventHandlerRef?
    private var screenshotHotKeyRef: EventHotKeyRef?
    private var screenshotTranslateHotKeyRef: EventHotKeyRef?
    private var lastTriggerTime: TimeInterval = 0

    deinit {
        unregisterAll()
        if let handler = eventHandlerRef {
            RemoveEventHandler(handler)
            eventHandlerRef = nil
        }
    }

    static func isValidGlobalHotkey(ctrl: Bool, alt: Bool, shift: Bool, win: Bool, vk: Int) -> Bool {
        if vk <= 0 || vk == 0x1B {
            return false
        }
        let isStandalone = (vk == 0x2C) || (vk >= 0x70 && vk <= 0x7B)
        if !isStandalone && !ctrl && !alt && !shift && !win {
            return false
        }
        if !isStandalone && shift && !ctrl && !alt && !win {
            return false
        }
        return true
    }

    static func translateWindowsVkToCarbon(_ vk: Int) -> UInt32? {
        // Explicitly refuse Escape or invalid keys.
        if vk <= 0 || vk == 0x1B {
            return nil
        }
        return vkToCarbonMap[vk]
    }

    static func translateModifiers(ctrl: Bool, alt: Bool, shift: Bool, win: Bool) -> UInt32 {
        var mods: UInt32 = 0
        if ctrl { mods |= UInt32(controlKey) }
        if alt { mods |= UInt32(optionKey) }
        if shift { mods |= UInt32(shiftKey) }
        if win { mods |= UInt32(cmdKey) }
        return mods
    }

    private func ensureEventHandlerInstalled() {
        guard eventHandlerRef == nil else { return }
        var eventSpec = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )
        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        let status = InstallEventHandler(
            GetApplicationEventTarget(),
            { (_: EventHandlerCallRef?, event: EventRef?, userData: UnsafeMutableRawPointer?) -> OSStatus in
                guard let event = event, let userData = userData else {
                    return OSStatus(eventNotHandledErr)
                }
                var hotKeyID = EventHotKeyID()
                let err = GetEventParameter(
                    event,
                    EventParamName(kEventParamDirectObject),
                    EventParamType(typeEventHotKeyID),
                    nil,
                    MemoryLayout<EventHotKeyID>.size,
                    nil,
                    &hotKeyID
                )
                guard err == noErr, hotKeyID.signature == HotkeyManager.hotkeySignature else {
                    return OSStatus(eventNotHandledErr)
                }
                let manager = Unmanaged<HotkeyManager>.fromOpaque(userData).takeUnretainedValue()
                manager.handleHotKeyPressed(id: hotKeyID.id)
                return noErr
            },
            1,
            &eventSpec,
            selfPtr,
            &eventHandlerRef
        )
        if status != noErr {
            eventHandlerRef = nil
        }
    }

    private func handleHotKeyPressed(id: UInt32) {
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastTriggerTime < 0.28 {
            return
        }
        lastTriggerTime = now
        DispatchQueue.main.async { [weak self] in
            guard let self = self else { return }
            switch id {
            case HotkeyManager.screenshotHotkeyID:
                self.onScreenshotHotkey?()
            case HotkeyManager.screenshotTranslateHotkeyID:
                self.onScreenshotTranslateHotkey?()
            default:
                break
            }
        }
    }

    func configure(config: HelperConfig, paused: Bool) {
        unregisterAll()
        guard config.enabled && !paused else {
            isActive = false
            return
        }
        ensureEventHandlerInstalled()
        guard eventHandlerRef != nil else {
            isActive = false
            return
        }

        var registeredAny = false
        var shotCombo: (UInt32, UInt32)?

        if HotkeyManager.isValidGlobalHotkey(
            ctrl: config.screenshotHotkeyCtrl,
            alt: config.screenshotHotkeyAlt,
            shift: config.screenshotHotkeyShift,
            win: config.screenshotHotkeyWin,
            vk: config.screenshotHotkeyVk
        ), let carbonKey = HotkeyManager.translateWindowsVkToCarbon(config.screenshotHotkeyVk) {
            let mods = HotkeyManager.translateModifiers(
                ctrl: config.screenshotHotkeyCtrl,
                alt: config.screenshotHotkeyAlt,
                shift: config.screenshotHotkeyShift,
                win: config.screenshotHotkeyWin
            )
            let id = EventHotKeyID(signature: HotkeyManager.hotkeySignature, id: HotkeyManager.screenshotHotkeyID)
            var ref: EventHotKeyRef?
            if RegisterEventHotKey(carbonKey, mods, id, GetApplicationEventTarget(), 0, &ref) == noErr, let validRef = ref {
                screenshotHotKeyRef = validRef
                shotCombo = (carbonKey, mods)
                registeredAny = true
            }
        }

        if HotkeyManager.isValidGlobalHotkey(
            ctrl: config.screenshotTranslateHotkeyCtrl,
            alt: config.screenshotTranslateHotkeyAlt,
            shift: config.screenshotTranslateHotkeyShift,
            win: config.screenshotTranslateHotkeyWin,
            vk: config.screenshotTranslateHotkeyVk
        ), let carbonKey = HotkeyManager.translateWindowsVkToCarbon(config.screenshotTranslateHotkeyVk) {
            let mods = HotkeyManager.translateModifiers(
                ctrl: config.screenshotTranslateHotkeyCtrl,
                alt: config.screenshotTranslateHotkeyAlt,
                shift: config.screenshotTranslateHotkeyShift,
                win: config.screenshotTranslateHotkeyWin
            )
            let isDuplicate = shotCombo.map { $0.0 == carbonKey && $0.1 == mods } ?? false
            if !isDuplicate {
                let id = EventHotKeyID(signature: HotkeyManager.hotkeySignature, id: HotkeyManager.screenshotTranslateHotkeyID)
                var ref: EventHotKeyRef?
                if RegisterEventHotKey(carbonKey, mods, id, GetApplicationEventTarget(), 0, &ref) == noErr, let validRef = ref {
                    screenshotTranslateHotKeyRef = validRef
                    registeredAny = true
                }
            }
        }

        isActive = registeredAny
    }

    func unregisterAll() {
        if let ref = screenshotHotKeyRef {
            UnregisterEventHotKey(ref)
            screenshotHotKeyRef = nil
        }
        if let ref = screenshotTranslateHotKeyRef {
            UnregisterEventHotKey(ref)
            screenshotTranslateHotKeyRef = nil
        }
        isActive = false
    }
}

// MARK: - Selection Engine Outcomes

struct ProbeOutcome {
    var offered: Bool = false
    var reason: String = ""
    var processName: String = ""
    var strategy: String = "none"
    var editability: String = "unknown"
    var pid: pid_t = 0
    var anchorCgRect: CGRect = .zero
}

struct ReadOutcome {
    var ok: Bool = false
    var reason: String = ""
    var text: String = ""
    var strategy: String = "none"
    var editability: String = "unknown"
}

struct ReplaceOutcome {
    var ok: Bool = false
    var reason: String = ""
}

// MARK: - Transient Pasteboard Guard

private final class PasteboardSnapshot {
    private static let transientType = NSPasteboard.PasteboardType("org.nspasteboard.TransientType")
    private static let autoGeneratedType = NSPasteboard.PasteboardType("org.nspasteboard.AutoGeneratedType")
    private static let concealedType = NSPasteboard.PasteboardType("org.nspasteboard.ConcealedType")
    private static let maxTotalBytes = 16 * 1024 * 1024

    private struct SavedItem {
        let entries: [(NSPasteboard.PasteboardType, Data)]
    }

    private var savedItems: [SavedItem] = []
    private var captured = false

    func capture(from pasteboard: NSPasteboard = .general) -> Bool {
        savedItems.removeAll()
        captured = false
        var totalBytes = 0
        guard let items = pasteboard.pasteboardItems else {
            captured = true
            return true
        }
        for item in items {
            var entries: [(NSPasteboard.PasteboardType, Data)] = []
            for type in item.types {
                if type == Self.transientType || type == Self.autoGeneratedType || type == Self.concealedType {
                    continue
                }
                guard let data = item.data(forType: type) else { continue }
                if data.isEmpty || totalBytes + data.count > Self.maxTotalBytes { continue }
                totalBytes += data.count
                entries.append((type, data))
            }
            if !entries.isEmpty {
                savedItems.append(SavedItem(entries: entries))
            }
        }
        captured = true
        return true
    }

    func restore(to pasteboard: NSPasteboard = .general) {
        guard captured else { return }
        pasteboard.clearContents()
        guard !savedItems.isEmpty else { return }
        var restored: [NSPasteboardItem] = []
        for saved in savedItems {
            let item = NSPasteboardItem()
            for (type, data) in saved.entries {
                item.setData(data, forType: type)
            }
            item.setData(Data(), forType: Self.transientType)
            item.setData(Data(), forType: Self.autoGeneratedType)
            restored.append(item)
        }
        pasteboard.writeObjects(restored)
    }

    static func writeTransientString(_ text: String, to pasteboard: NSPasteboard = .general) -> Bool {
        pasteboard.clearContents()
        let item = NSPasteboardItem()
        item.setString(text, forType: .string)
        item.setData(Data(), forType: transientType)
        item.setData(Data(), forType: autoGeneratedType)
        return pasteboard.writeObjects([item])
    }

    static func writePlainString(_ text: String, to pasteboard: NSPasteboard = .general) -> Bool {
        pasteboard.clearContents()
        let item = NSPasteboardItem()
        item.setString(text, forType: .string)
        return pasteboard.writeObjects([item])
    }

    static func waitForModifiersReleased(timeoutMs: Int) -> Bool {
        let mask: CGEventFlags = [.maskShift, .maskControl, .maskAlternate, .maskCommand]
        var waited = 0
        while waited < timeoutMs {
            let flags = CGEventSource.flagsState(.combinedSessionState)
            if flags.intersection(mask).isEmpty {
                return true
            }
            Thread.sleep(forTimeInterval: 0.015)
            waited += 15
        }
        return false
    }

    static func sendCommandShortcut(virtualKey: CGKeyCode) -> Bool {
        guard let source = CGEventSource(stateID: .hidSystemState),
              let keyDown = CGEvent(keyboardEventSource: source, virtualKey: virtualKey, keyDown: true),
              let keyUp = CGEvent(keyboardEventSource: source, virtualKey: virtualKey, keyDown: false) else {
            return false
        }
        keyDown.flags = .maskCommand
        keyUp.flags = .maskCommand
        keyDown.post(tap: .cghidEventTap)
        usleep(12_000)
        keyUp.post(tap: .cghidEventTap)
        return true
    }
}

// MARK: - Selection Engine

final class SelectionEngine {
    private static let browserIdentifiers: Set<String> = [
        "safari", "google chrome", "chrome", "chromium", "microsoft edge", "msedge",
        "brave", "brave browser", "arc", "firefox", "opera", "vivaldi", "orion", "zen", "zen browser",
    ]

    private let tokenLock = NSLock()
    private var activeToken: SelectionToken?
    private let axStateLock = NSLock()
    private var manualAxActivatedPids = Set<pid_t>()
    private var promptedAxOnce: Bool = false

    private enum CopyMenuState {
        case enabled(AXUIElement)
        case disabled
        case notFound
    }

    private func enableManualAccessibilityIfNeeded(pid: pid_t) {
        guard pid > 0 else { return }
        axStateLock.lock()
        if manualAxActivatedPids.count > 128 {
            manualAxActivatedPids.removeAll()
        }
        let inserted = manualAxActivatedPids.insert(pid).inserted
        axStateLock.unlock()
        guard inserted else { return }
        let appEl = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(appEl, 0.15)
        AXUIElementSetAttributeValue(appEl, "AXManualAccessibility" as CFString, kCFBooleanTrue)
    }

    private func promptAccessibilityOnceIfNeeded() {
        axStateLock.lock()
        let shouldPrompt = !promptedAxOnce
        if shouldPrompt {
            promptedAxOnce = true
        }
        axStateLock.unlock()
        guard shouldPrompt else { return }
        if Thread.isMainThread {
            _ = MacSystemGuards.isAccessibilityTrusted(prompt: true)
        } else {
            DispatchQueue.main.async {
                _ = MacSystemGuards.isAccessibilityTrusted(prompt: true)
            }
        }
    }

    // MARK: Token Lifecycle

    func getActiveTokenSnapshot() -> SelectionToken? {
        tokenLock.lock()
        defer { tokenLock.unlock() }
        return activeToken
    }

    func isTokenActive(_ tokenId: String) -> Bool {
        tokenLock.lock()
        defer { tokenLock.unlock() }
        guard let tok = activeToken else { return false }
        return !tok.invalidated && tok.tokenId == tokenId
    }

    func issueToken(
        probe: ProbeOutcome,
        trigger: String,
        isObsidian: Bool,
        downCgPt: CGPoint,
        upCgPt: CGPoint
    ) -> SelectionToken {
        let tok = SelectionToken(
            tokenId: UUID().uuidString.replacingOccurrences(of: "-", with: ""),
            pid: probe.pid,
            processName: probe.processName,
            trigger: trigger,
            strategy: probe.strategy,
            editability: probe.editability,
            anchorCgRect: probe.anchorCgRect,
            downCgPt: downCgPt,
            upCgPt: upCgPt,
            isObsidian: isObsidian
        )
        tokenLock.lock()
        activeToken = tok
        tokenLock.unlock()
        return tok
    }

    func invalidateActiveToken() {
        tokenLock.lock()
        activeToken?.invalidated = true
        activeToken = nil
        tokenLock.unlock()
    }

    func validateTokenForObsidianAction(_ tokenId: String, consume: Bool) -> SelectionToken? {
        return validateAndConsumeToken(tokenId, consume: consume, ttlSeconds: 30)
    }

    func tryBeginReplace(_ tokenId: String) -> (token: SelectionToken?, reason: String) {
        tokenLock.lock()
        defer { tokenLock.unlock() }
        guard let tok = activeToken, !tok.invalidated, tok.tokenId == tokenId else {
            return (nil, "token-mismatch")
        }
        if tok.isExpired(ttlSeconds: 120) {
            tok.invalidated = true
            activeToken = nil
            return (nil, "token-expired")
        }
        if tok.replaceInFlight || tok.consumedForReplace {
            return (nil, "replace-already-in-progress")
        }
        tok.replaceInFlight = true
        return (tok, "ok")
    }

    func endReplace(_ tokenId: String, succeeded: Bool) {
        tokenLock.lock()
        defer { tokenLock.unlock() }
        guard let tok = activeToken, tok.tokenId == tokenId else { return }
        tok.replaceInFlight = false
        if succeeded {
            tok.consumedForReplace = true
            tok.invalidated = true
            activeToken = nil
        }
    }

    private func validateAndConsumeToken(_ tokenId: String, consume: Bool, ttlSeconds: TimeInterval) -> SelectionToken? {
        tokenLock.lock()
        defer { tokenLock.unlock() }
        guard let tok = activeToken, !tok.invalidated, tok.tokenId == tokenId else {
            return nil
        }
        if tok.isExpired(ttlSeconds: ttlSeconds) {
            tok.invalidated = true
            return nil
        }
        if consume {
            if tok.consumedForAction {
                return nil
            }
            tok.consumedForAction = true
        }
        return tok
    }

    // MARK: External Probe

    func probeExternalApp(
        config: HelperConfig,
        app: FrontmostAppInfo,
        trigger: String,
        downCgPt: CGPoint,
        upCgPt: CGPoint
    ) -> ProbeOutcome {
        var outcome = ProbeOutcome()
        outcome.pid = app.pid
        outcome.processName = app.processName
        outcome.anchorCgRect = CGRect(x: upCgPt.x, y: upCgPt.y, width: 4, height: 20)

        if app.pid <= 0 {
            outcome.reason = "no-foreground-window"
            return outcome
        }
        if MacSystemGuards.isWorkstationLocked() {
            outcome.reason = "workstation-locked"
            return outcome
        }
        if MacSystemGuards.isBlacklisted(config, app: app) {
            outcome.reason = "rejected:blacklist"
            return outcome
        }

        let isTerminal = MacSystemGuards.isTerminal(config, app: app)
        let isBrowser = isBrowserApp(app)
        let axTrusted = MacSystemGuards.isAccessibilityTrusted(prompt: false)

        if !axTrusted {
            promptAccessibilityOnceIfNeeded()
            outcome.offered = true
            outcome.reason = "offered:ax-untrusted"
            outcome.strategy = "ax-untrusted"
            outcome.editability = "readonly"
            return outcome
        }

        let ax = inspectAccessibility(
            pid: app.pid,
            downCgPt: downCgPt,
            upCgPt: upCgPt,
            readText: false,
            isTerminal: isTerminal
        )
        if ax.isPassword {
            outcome.reason = "rejected:password"
            return outcome
        }
        if ax.hasSelection {
            outcome.offered = true
            outcome.reason = "offered"
            outcome.strategy = "ax"
            outcome.editability = isTerminal ? "readonly" : ax.editability
            outcome.anchorCgRect = validateAnchorRect(ax.selectionCgRect, fallbackPt: upCgPt)
            return outcome
        }

        if !isBrowser {
            if case .disabled = findCopyMenuItem(pid: app.pid) {
                outcome.reason = "rejected:copy-menu-disabled"
                return outcome
            }
        }

        if !config.compatFallbackEnabled {
            outcome.reason = isTerminal ? "rejected:terminal-no-ax" : "rejected:no-ax-selection"
            return outcome
        }

        // Only allow pasteboard fallback on explicit user click later; never touch pasteboard during probe.
        outcome.offered = true
        outcome.reason = "offered"
        outcome.strategy = "pasteboard-fallback"
        outcome.editability = isTerminal ? "readonly" : "unknown"
        return outcome
    }

    func probeSelectAllExternalApp(
        config: HelperConfig,
        app: FrontmostAppInfo,
        fallbackCursorPt: CGPoint
    ) -> ProbeOutcome {
        var outcome = ProbeOutcome()
        outcome.pid = app.pid
        outcome.processName = app.processName
        outcome.anchorCgRect = CGRect(x: fallbackCursorPt.x, y: fallbackCursorPt.y, width: 4, height: 20)

        if app.pid <= 0 {
            outcome.reason = "no-foreground-window"
            return outcome
        }
        if MacSystemGuards.isWorkstationLocked() {
            outcome.reason = "workstation-locked"
            return outcome
        }
        if MacSystemGuards.isBlacklisted(config, app: app) {
            outcome.reason = "rejected:blacklist"
            return outcome
        }
        if MacSystemGuards.isTerminal(config, app: app) {
            outcome.reason = "rejected:terminal-select-all"
            return outcome
        }
        guard MacSystemGuards.isAccessibilityTrusted(prompt: false) else {
            outcome.reason = "rejected:ax-untrusted-select-all"
            return outcome
        }

        enableManualAccessibilityIfNeeded(pid: app.pid)

        guard let focusEl = copyFocusedElement(pid: app.pid) else {
            outcome.reason = "rejected:no-focused-element"
            return outcome
        }
        AXUIElementSetMessagingTimeout(focusEl, 0.15)
        if isPasswordElement(focusEl) {
            outcome.reason = "rejected:password"
            return outcome
        }

        let role = copyStringAttribute(focusEl, kAXRoleAttribute as CFString) ?? ""
        guard resolveEditability(focusEl, role: role) == "editable" else {
            outcome.reason = "rejected:not-editable"
            return outcome
        }

        if let valueStr = copyStringAttribute(focusEl, kAXValueAttribute as CFString),
           valueStr.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            outcome.reason = "rejected:empty-input"
            return outcome
        }

        let item = inspectSingleElement(focusEl, readText: false, isTerminal: false, fallbackPt: fallbackCursorPt)
        if item.isPassword {
            outcome.reason = "rejected:password"
            return outcome
        }
        var targetEl = focusEl
        var selectedItem = item
        if !selectedItem.hasSelection, let ancestor = copyEditableAncestor(focusEl) {
            AXUIElementSetMessagingTimeout(ancestor, 0.12)
            if isPasswordElement(ancestor) {
                outcome.reason = "rejected:password"
                return outcome
            }
            if let ancVal = copyStringAttribute(ancestor, kAXValueAttribute as CFString),
               ancVal.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                outcome.reason = "rejected:empty-input"
                return outcome
            }
            let ancItem = inspectSingleElement(ancestor, readText: false, isTerminal: false, fallbackPt: fallbackCursorPt)
            if ancItem.isPassword {
                outcome.reason = "rejected:password"
                return outcome
            }
            if ancItem.hasSelection {
                targetEl = ancestor
                selectedItem = ancItem
            }
        }
        guard selectedItem.hasSelection else {
            outcome.reason = "rejected:no-selection"
            return outcome
        }

        let hostRect = elementFrame(targetEl) ?? elementFrame(focusEl)
        outcome.offered = true
        outcome.reason = "offered"
        outcome.strategy = "ax"
        outcome.editability = "editable"
        outcome.anchorCgRect = normalizeSelectAllAnchorRect(selectedItem.rawSelectionCgRect, host: hostRect, fallbackPt: fallbackCursorPt)
        return outcome
    }

    // MARK: External Read

    func readExternalSelection(config: HelperConfig, tokenId: String, consume: Bool) -> ReadOutcome {
        var outcome = ReadOutcome()
        guard let tok = validateAndConsumeToken(tokenId, consume: consume, ttlSeconds: 30) else {
            outcome.reason = "token-invalid-or-expired"
            return outcome
        }
        if MacSystemGuards.isWorkstationLocked() {
            outcome.reason = "workstation-locked"
            return outcome
        }
        guard let front = MacSystemGuards.frontmostApp(obsidianPid: 0), front.pid == tok.pid else {
            outcome.reason = "source-changed"
            return outcome
        }
        if MacSystemGuards.isBlacklisted(config, app: front) {
            outcome.reason = "rejected:blacklist"
            return outcome
        }

        let isTerminal = MacSystemGuards.isTerminal(config, app: front)
        outcome.editability = isTerminal ? "readonly" : tok.editability

        guard MacSystemGuards.isAccessibilityTrusted(prompt: false) else {
            outcome.ok = false
            outcome.reason = "ax-permission-required"
            outcome.strategy = "ax-untrusted"
            outcome.editability = "readonly"
            return outcome
        }

        if tok.trigger == "select_all" {
            if isTerminal {
                outcome.reason = "rejected:terminal-select-all"
                return outcome
            }
            enableManualAccessibilityIfNeeded(pid: front.pid)
            if let focusEl = copyFocusedElement(pid: front.pid) {
                let candidates: [AXUIElement] = [focusEl] + (copyEditableAncestor(focusEl).map { [$0] } ?? [])
                for cand in candidates {
                    let item = inspectSingleElement(cand, readText: true, isTerminal: false, fallbackPt: tok.upCgPt)
                    if item.isPassword {
                        outcome.reason = "rejected:password"
                        return outcome
                    }
                    let trimmed = item.text.trimmingCharacters(in: .whitespacesAndNewlines)
                    if !trimmed.isEmpty {
                        outcome.ok = true
                        outcome.text = trimmed
                        outcome.strategy = "ax"
                        outcome.reason = "ok"
                        if item.editability != "unknown" {
                            outcome.editability = item.editability
                        }
                        return outcome
                    }
                }
            }
            // Never fall through to cursor-hit inspectAccessibility for select_all (mouse cursor may rest over unrelated text).
            guard config.compatFallbackEnabled else {
                outcome.reason = "no-selection-ax"
                return outcome
            }
            guard let copied = readViaTransientPasteboardCopy(expectedPid: tok.pid) else {
                outcome.reason = "no-selection-found"
                return outcome
            }
            let copiedTrimmed = copied.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !copiedTrimmed.isEmpty else {
                outcome.reason = "no-selection-found"
                return outcome
            }
            outcome.ok = true
            outcome.text = copiedTrimmed
            outcome.strategy = "pasteboard-fallback"
            outcome.reason = "ok"
            outcome.editability = "editable"
            return outcome
        }

        let ax = inspectAccessibility(
            pid: front.pid,
            downCgPt: tok.downCgPt,
            upCgPt: tok.upCgPt,
            readText: true,
            isTerminal: isTerminal
        )
        if ax.isPassword {
            outcome.reason = "rejected:password"
            return outcome
        }
        let axTrimmed = ax.text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !axTrimmed.isEmpty {
            outcome.ok = true
            outcome.text = axTrimmed
            outcome.strategy = "ax"
            outcome.reason = "ok"
            if isTerminal {
                outcome.editability = "readonly"
            } else if ax.editability != "unknown" {
                outcome.editability = ax.editability
            }
            return outcome
        }

        guard config.compatFallbackEnabled else {
            outcome.reason = "no-selection-ax"
            return outcome
        }

        guard let copied = readViaTransientPasteboardCopy(expectedPid: tok.pid) else {
            outcome.reason = "no-selection-found"
            return outcome
        }
        let trimmed = copied.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            outcome.reason = "no-selection-found"
            return outcome
        }
        outcome.ok = true
        outcome.text = trimmed
        outcome.strategy = "pasteboard-fallback"
        outcome.reason = "ok"
        outcome.editability = isTerminal ? "readonly" : outcome.editability
        return outcome
    }

    private func readViaTransientPasteboardCopy(expectedPid: pid_t) -> String? {
        guard let front = MacSystemGuards.frontmostApp(obsidianPid: 0), front.pid == expectedPid else {
            return nil
        }
        let pb = NSPasteboard.general
        let snapshot = PasteboardSnapshot()
        let captured = snapshot.capture(from: pb)
        var changed = false
        defer {
            if captured && changed {
                snapshot.restore(to: pb)
            }
        }

        // First try invoking Edit -> Copy directly via AX menu action (avoids injecting synthetic keystrokes).
        if case .enabled(let menuItem) = findCopyMenuItem(pid: expectedPid) {
            let seqBefore = pb.changeCount
            AXUIElementSetMessagingTimeout(menuItem, 0.12)
            if AXUIElementPerformAction(menuItem, kAXPressAction as CFString) == .success {
                var waited = 0
                while waited < 120 {
                    Thread.sleep(forTimeInterval: 0.015)
                    waited += 15
                    if pb.changeCount != seqBefore {
                        changed = true
                        break
                    }
                }
                if changed {
                    Thread.sleep(forTimeInterval: 0.015)
                    return pb.string(forType: .string)
                }
            }
        }

        // Safe macOS fallback: Cmd+C (never Ctrl+C, so it is safe in terminals too).
        guard PasteboardSnapshot.waitForModifiersReleased(timeoutMs: 220) else {
            return nil
        }
        guard let currentFront = MacSystemGuards.frontmostApp(obsidianPid: 0), currentFront.pid == expectedPid else {
            return nil
        }
        let seqBefore = pb.changeCount
        guard PasteboardSnapshot.sendCommandShortcut(virtualKey: CGKeyCode(kVK_ANSI_C)) else {
            return nil
        }
        var waited = 0
        while waited < 180 {
            Thread.sleep(forTimeInterval: 0.015)
            waited += 15
            if pb.changeCount != seqBefore {
                changed = true
                break
            }
        }
        guard changed else { return nil }
        Thread.sleep(forTimeInterval: 0.015)
        return pb.string(forType: .string)
    }

    // MARK: External Replace

    func replaceInExternalApp(config: HelperConfig, token: SelectionToken, text: String) -> ReplaceOutcome {
        var res = ReplaceOutcome()
        guard !text.isEmpty else {
            res.reason = "empty-replacement"
            return res
        }
        guard !token.invalidated else {
            res.reason = "token-mismatch"
            return res
        }
        if token.isExpired(ttlSeconds: 120) {
            res.reason = "token-expired"
            return res
        }
        if MacSystemGuards.isWorkstationLocked() {
            res.reason = "workstation-locked"
            return res
        }
        guard let front = MacSystemGuards.frontmostApp(obsidianPid: 0), front.pid == token.pid else {
            res.reason = "source-window-changed"
            return res
        }
        if MacSystemGuards.isBlacklisted(config, app: front) {
            res.reason = "rejected:blacklist"
            return res
        }
        if MacSystemGuards.isTerminal(config, app: front) {
            res.reason = "rejected:terminal-no-paste"
            return res
        }
        guard MacSystemGuards.isAccessibilityTrusted(prompt: false) else {
            res.reason = "rejected:accessibility-not-trusted"
            return res
        }

        if let focusEl = copyFocusedElement(pid: front.pid) {
            AXUIElementSetMessagingTimeout(focusEl, 0.25)
            if isPasswordElement(focusEl) {
                res.reason = "rejected:password"
                return res
            }
            let axErr = AXUIElementSetAttributeValue(focusEl, kAXSelectedTextAttribute as CFString, text as CFTypeRef)
            if axErr == .success {
                res.ok = true
                res.reason = "replaced"
                return res
            }
        }

        // Fallback: transient pasteboard snapshot + Cmd+V + restore after 180ms.
        guard PasteboardSnapshot.waitForModifiersReleased(timeoutMs: 220) else {
            res.reason = "modifiers-held"
            return res
        }
        let pb = NSPasteboard.general
        let snapshot = PasteboardSnapshot()
        let captured = snapshot.capture(from: pb)
        defer {
            if captured {
                snapshot.restore(to: pb)
            }
        }

        guard PasteboardSnapshot.writeTransientString(text, to: pb) else {
            res.reason = "clipboard-busy"
            return res
        }
        Thread.sleep(forTimeInterval: 0.025)
        guard let currentFront = MacSystemGuards.frontmostApp(obsidianPid: 0), currentFront.pid == token.pid else {
            res.reason = "source-window-changed"
            return res
        }
        guard PasteboardSnapshot.sendCommandShortcut(virtualKey: CGKeyCode(kVK_ANSI_V)) else {
            res.reason = "key-injection-failed"
            return res
        }
        Thread.sleep(forTimeInterval: 0.180)
        res.ok = true
        res.reason = "replaced"
        return res
    }

    // MARK: Accessibility Helpers

    private struct AxInspectResult {
        var isPassword = false
        var hasSelection = false
        var text = ""
        var editability = "unknown"
        var selectionCgRect: CGRect = .zero
        var rawSelectionCgRect: CGRect = .zero
    }

    private func inspectAccessibility(
        pid: pid_t,
        downCgPt: CGPoint,
        upCgPt: CGPoint,
        readText: Bool,
        isTerminal: Bool
    ) -> AxInspectResult {
        enableManualAccessibilityIfNeeded(pid: pid)

        var res = AxInspectResult()
        let focusedEl = copyFocusedElement(pid: pid)
        let hitUpEl = copyElementAtPosition(upCgPt, expectedPid: pid)
        let midPt = CGPoint(x: (downCgPt.x + upCgPt.x) * 0.5, y: (downCgPt.y + upCgPt.y) * 0.5)
        let hitMidEl = (abs(midPt.x - upCgPt.x) > 2 || abs(midPt.y - upCgPt.y) > 2)
            ? copyElementAtPosition(midPt, expectedPid: pid)
            : nil

        if let el = focusedEl, isPasswordElement(el) {
            res.isPassword = true
            return res
        }
        if let el = hitUpEl, isPasswordElement(el) {
            res.isPassword = true
            return res
        }

        var candidates: [AXUIElement] = []
        func appendUnique(_ el: AXUIElement?) {
            guard let el = el else { return }
            if !candidates.contains(where: { CFEqual($0, el) }) {
                candidates.append(el)
            }
        }
        appendUnique(focusedEl)
        appendUnique(hitUpEl)
        appendUnique(hitMidEl)

        var checked: [AXUIElement] = []
        for el in candidates {
            checked.append(el)
            let item = inspectSingleElement(el, readText: readText, isTerminal: isTerminal, fallbackPt: upCgPt)
            if item.isPassword {
                res.isPassword = true
                return res
            }
            if item.hasSelection {
                return item
            }
            if res.editability == "unknown" && item.editability != "unknown" {
                res.editability = isTerminal ? "readonly" : item.editability
            }
        }

        // BFS descendant search (depth <= 3, max 16 visited nodes) for AXTextArea / AXWebArea (e.g. Terminal.app, split panes).
        var queue: [(AXUIElement, Int)] = []
        var visited: [AXUIElement] = []
        func enqueueIfNew(_ el: AXUIElement?, depth: Int) {
            guard let el = el else { return }
            if !visited.contains(where: { CFEqual($0, el) }) && !queue.contains(where: { CFEqual($0.0, el) }) {
                queue.append((el, depth))
            }
        }
        enqueueIfNew(focusedEl, depth: 0)
        enqueueIfNew(copyFocusedWindow(pid: pid), depth: 0)

        let skipExpandRoles: Set<String> = [
            "AXButton", "AXImage", "AXMenuButton", "AXToolbar", "AXMenuBar",
            "AXMenu", "AXMenuItem", "AXScrollBar", "AXValueIndicator", "AXStaticText",
        ]

        while !queue.isEmpty && visited.count < 16 {
            let (node, depth) = queue.removeFirst()
            visited.append(node)
            AXUIElementSetMessagingTimeout(node, 0.15)
            let role = copyStringAttribute(node, kAXRoleAttribute as CFString) ?? ""

            if (role == "AXTextArea" || role == "AXWebArea") && !checked.contains(where: { CFEqual($0, node) }) {
                checked.append(node)
                let item = inspectSingleElement(node, readText: readText, isTerminal: isTerminal, fallbackPt: upCgPt)
                if item.isPassword {
                    res.isPassword = true
                    return res
                }
                if item.hasSelection {
                    return item
                }
                if res.editability == "unknown" && item.editability != "unknown" {
                    res.editability = isTerminal ? "readonly" : item.editability
                }
            }

            if depth < 3 && !skipExpandRoles.contains(role) {
                if let children = copyAttribute(node, kAXChildrenAttribute as CFString) as? [AXUIElement] {
                    for child in children.prefix(24) {
                        enqueueIfNew(child, depth: depth + 1)
                    }
                }
            }
        }

        return res
    }

    private func inspectSingleElement(
        _ el: AXUIElement,
        readText: Bool,
        isTerminal: Bool,
        fallbackPt: CGPoint
    ) -> AxInspectResult {
        var res = AxInspectResult()
        AXUIElementSetMessagingTimeout(el, 0.15)

        if isPasswordElement(el) {
            res.isPassword = true
            return res
        }

        let role = copyStringAttribute(el, kAXRoleAttribute as CFString) ?? ""
        res.editability = isTerminal ? "readonly" : resolveEditability(el, role: role)

        var selectedRange: CFRange?
        var selectedRangeRef: CFTypeRef?
        if let rangeVal = copyAttribute(el, kAXSelectedTextRangeAttribute as CFString) {
            if CFGetTypeID(rangeVal) == AXValueGetTypeID() {
                var range = CFRange(location: 0, length: 0)
                if AXValueGetValue(rangeVal as! AXValue, .cfRange, &range), range.length > 0 {
                    selectedRange = range
                    selectedRangeRef = rangeVal
                    res.hasSelection = true
                }
            }
        }

        if let selText = copyStringAttribute(el, kAXSelectedTextAttribute as CFString),
           !selText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            res.hasSelection = true
            if readText {
                res.text = selText
            }
        }

        if res.hasSelection && readText && res.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           let rangeRef = selectedRangeRef,
           let rangeText = stringForRange(el, rangeVal: rangeRef),
           !rangeText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            res.text = rangeText
        }

        if res.hasSelection {
            if let range = selectedRange, let rect = boundsForRange(el, range: range) {
                res.rawSelectionCgRect = rect
                res.selectionCgRect = validateAnchorRect(rect, fallbackPt: fallbackPt)
            } else {
                res.selectionCgRect = CGRect(x: fallbackPt.x, y: fallbackPt.y, width: 4, height: 20)
            }
            return res
        }

        // Chromium / Safari / Electron web content text marker range fallback.
        if let markerRange = copyAttribute(el, "AXSelectedTextMarkerRange" as CFString),
           let markerText = stringForTextMarkerRange(el, markerRange: markerRange),
           !markerText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            res.hasSelection = true
            if readText {
                res.text = markerText
            }
            if let rect = boundsForTextMarkerRange(el, markerRange: markerRange) {
                res.rawSelectionCgRect = rect
                res.selectionCgRect = validateAnchorRect(rect, fallbackPt: fallbackPt)
            } else {
                res.selectionCgRect = CGRect(x: fallbackPt.x, y: fallbackPt.y, width: 4, height: 20)
            }
        }

        return res
    }

    private func findCopyMenuItem(pid: pid_t) -> CopyMenuState {
        let appEl = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(appEl, 0.12)
        guard let menuBarRef = copyAttribute(appEl, kAXMenuBarAttribute as CFString),
              CFGetTypeID(menuBarRef) == AXUIElementGetTypeID() else {
            return .notFound
        }
        let menuBar = menuBarRef as! AXUIElement
        AXUIElementSetMessagingTimeout(menuBar, 0.12)
        guard let rawTopItems = copyAttribute(menuBar, kAXChildrenAttribute as CFString) as? [AXUIElement],
              !rawTopItems.isEmpty else {
            return .notFound
        }
        let topCount = min(rawTopItems.count, 8)
        var order: [Int] = []
        for idx in [2, 3, 1, 4, 0, 5, 6, 7] where idx < topCount {
            order.append(idx)
        }
        for idx in order {
            let barItem = rawTopItems[idx]
            AXUIElementSetMessagingTimeout(barItem, 0.12)
            guard let barChildren = copyAttribute(barItem, kAXChildrenAttribute as CFString) as? [AXUIElement],
                  let menu = barChildren.first(where: { (copyStringAttribute($0, kAXRoleAttribute as CFString) ?? "") == "AXMenu" }) else {
                continue
            }
            AXUIElementSetMessagingTimeout(menu, 0.12)
            guard let menuItems = copyAttribute(menu, kAXChildrenAttribute as CFString) as? [AXUIElement] else {
                continue
            }
            for item in menuItems.prefix(35) {
                AXUIElementSetMessagingTimeout(item, 0.12)
                guard let cmdChar = copyStringAttribute(item, "AXMenuItemCmdChar" as CFString),
                      cmdChar.uppercased() == "C" else {
                    continue
                }
                let mods = (copyAttribute(item, "AXMenuItemCmdModifiers" as CFString) as? Int) ?? 0
                guard mods == 0 else { continue }
                let enabled = (copyAttribute(item, kAXEnabledAttribute as CFString) as? Bool) ?? true
                return enabled ? .enabled(item) : .disabled
            }
        }
        return .notFound
    }

    private func copyFocusedElement(pid: pid_t) -> AXUIElement? {
        let appEl = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(appEl, 0.15)
        var focusedRef: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(appEl, kAXFocusedUIElementAttribute as CFString, &focusedRef)
        if err == .success, let el = focusedRef, CFGetTypeID(el) == AXUIElementGetTypeID() {
            return (el as! AXUIElement)
        }
        return nil
    }

    private func copyFocusedWindow(pid: pid_t) -> AXUIElement? {
        let appEl = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(appEl, 0.15)
        var winRef: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(appEl, kAXFocusedWindowAttribute as CFString, &winRef)
        if err == .success, let el = winRef, CFGetTypeID(el) == AXUIElementGetTypeID() {
            return (el as! AXUIElement)
        }
        return nil
    }

    private func copyElementAtPosition(_ cgPt: CGPoint, expectedPid: pid_t) -> AXUIElement? {
        let sysWide = AXUIElementCreateSystemWide()
        AXUIElementSetMessagingTimeout(sysWide, 0.15)
        var elRef: AXUIElement?
        let err = AXUIElementCopyElementAtPosition(sysWide, Float(cgPt.x), Float(cgPt.y), &elRef)
        guard err == .success, let el = elRef else {
            return nil
        }
        var elPid: pid_t = 0
        guard AXUIElementGetPid(el, &elPid) == .success, elPid == expectedPid else {
            return nil
        }
        return el
    }

    private func isPasswordElement(_ el: AXUIElement) -> Bool {
        let role = copyStringAttribute(el, kAXRoleAttribute as CFString) ?? ""
        let subrole = copyStringAttribute(el, kAXSubroleAttribute as CFString) ?? ""
        if role == "AXSecureTextField" || subrole == "AXSecureTextField" || subrole == "AXPasswordField" {
            return true
        }
        if let protectedAttr = copyAttribute(el, "AXProtected" as CFString) as? Bool, protectedAttr {
            return true
        }
        return false
    }

    private func copyEditableAncestor(_ el: AXUIElement) -> AXUIElement? {
        guard let editableAncestorRef = copyAttribute(el, "AXEditableAncestor" as CFString),
              CFGetTypeID(editableAncestorRef) == AXUIElementGetTypeID() else {
            return nil
        }
        let ancestor = editableAncestorRef as! AXUIElement
        AXUIElementSetMessagingTimeout(ancestor, 0.12)
        let ancestorRole = copyStringAttribute(ancestor, kAXRoleAttribute as CFString) ?? ""
        guard ancestorRole != "AXStaticText" && ancestorRole != "AXWebArea" && !isPasswordElement(ancestor) else {
            return nil
        }
        let ancestorEnabled = (copyAttribute(ancestor, kAXEnabledAttribute as CFString) as? Bool) ?? true
        return ancestorEnabled ? ancestor : nil
    }

    private func resolveEditability(_ el: AXUIElement, role: String) -> String {
        if let enabled = copyAttribute(el, kAXEnabledAttribute as CFString) as? Bool, !enabled {
            return "readonly"
        }
        var settable: DarwinBoolean = false
        if AXUIElementIsAttributeSettable(el, kAXSelectedTextAttribute as CFString, &settable) == .success,
           settable.boolValue {
            return "editable"
        }
        if role == "AXTextField" || role == "AXTextArea" || role == "AXComboBox" || role == "AXSearchField" {
            var valueSettable: DarwinBoolean = false
            if AXUIElementIsAttributeSettable(el, kAXValueAttribute as CFString, &valueSettable) == .success,
               valueSettable.boolValue {
                return "editable"
            }
            return "readonly"
        }
        if role == "AXStaticText" || role == "AXWebArea" {
            return "readonly"
        }
        if copyEditableAncestor(el) != nil {
            return "editable"
        }
        return "unknown"
    }

    private func copyAttribute(_ el: AXUIElement, _ attr: CFString) -> CFTypeRef? {
        var ref: CFTypeRef?
        let err = AXUIElementCopyAttributeValue(el, attr, &ref)
        guard err == .success else { return nil }
        return ref
    }

    private func copyStringAttribute(_ el: AXUIElement, _ attr: CFString) -> String? {
        guard let ref = copyAttribute(el, attr) else { return nil }
        return ref as? String
    }

    private func boundsForRange(_ el: AXUIElement, range: CFRange) -> CGRect? {
        var r = range
        guard let rangeVal = AXValueCreate(.cfRange, &r) else { return nil }
        var boundsRef: CFTypeRef?
        let err = AXUIElementCopyParameterizedAttributeValue(
            el,
            kAXBoundsForRangeParameterizedAttribute as CFString,
            rangeVal,
            &boundsRef
        )
        guard err == .success, let b = boundsRef, CFGetTypeID(b) == AXValueGetTypeID() else {
            return nil
        }
        var rect = CGRect.zero
        if AXValueGetValue(b as! AXValue, .cgRect, &rect), rect.width > 0 || rect.height > 0 {
            return rect
        }
        return nil
    }

    private func elementFrame(_ el: AXUIElement) -> CGRect? {
        guard let posRef = copyAttribute(el, kAXPositionAttribute as CFString),
              let sizeRef = copyAttribute(el, kAXSizeAttribute as CFString),
              CFGetTypeID(posRef) == AXValueGetTypeID(),
              CFGetTypeID(sizeRef) == AXValueGetTypeID() else {
            return nil
        }
        var pos = CGPoint.zero
        var size = CGSize.zero
        guard AXValueGetValue(posRef as! AXValue, .cgPoint, &pos),
              AXValueGetValue(sizeRef as! AXValue, .cgSize, &size),
              size.width > 0, size.height > 0 else {
            return nil
        }
        return CGRect(origin: pos, size: size)
    }

    private func stringForRange(_ el: AXUIElement, rangeVal: CFTypeRef) -> String? {
        var strRef: CFTypeRef?
        let err = AXUIElementCopyParameterizedAttributeValue(
            el,
            kAXStringForRangeParameterizedAttribute as CFString,
            rangeVal,
            &strRef
        )
        guard err == .success else { return nil }
        return strRef as? String
    }

    private func stringForTextMarkerRange(_ el: AXUIElement, markerRange: CFTypeRef) -> String? {
        var strRef: CFTypeRef?
        let err = AXUIElementCopyParameterizedAttributeValue(
            el,
            "AXStringForTextMarkerRange" as CFString,
            markerRange,
            &strRef
        )
        guard err == .success else { return nil }
        return strRef as? String
    }

    private func boundsForTextMarkerRange(_ el: AXUIElement, markerRange: CFTypeRef) -> CGRect? {
        var boundsRef: CFTypeRef?
        let err = AXUIElementCopyParameterizedAttributeValue(
            el,
            "AXBoundsForTextMarkerRange" as CFString,
            markerRange,
            &boundsRef
        )
        guard err == .success, let b = boundsRef, CFGetTypeID(b) == AXValueGetTypeID() else {
            return nil
        }
        var rect = CGRect.zero
        if AXValueGetValue(b as! AXValue, .cgRect, &rect), rect.width > 0 || rect.height > 0 {
            return rect
        }
        return nil
    }

    private func validateAnchorRect(_ rect: CGRect, fallbackPt: CGPoint) -> CGRect {
        if rect.width <= 0 || rect.height <= 0 || rect.width > 600 || rect.height > 120 {
            return CGRect(x: fallbackPt.x, y: fallbackPt.y, width: 4, height: 20)
        }
        return rect
    }

    private func normalizeSelectAllAnchorRect(_ rect: CGRect, host: CGRect?, fallbackPt: CGPoint) -> CGRect {
        func isUsable(_ r: CGRect) -> Bool {
            return r.origin.x.isFinite && r.origin.y.isFinite &&
                r.size.width.isFinite && r.size.height.isFinite &&
                r.width > 0 && r.height > 0 && r.width <= 3600
        }
        if isUsable(rect) {
            return CGRect(x: rect.origin.x, y: rect.origin.y, width: rect.width, height: min(rect.height, 40))
        }
        if let host = host, isUsable(host) {
            return CGRect(x: host.origin.x, y: host.origin.y, width: host.width, height: min(host.height, 40))
        }
        return CGRect(x: fallbackPt.x, y: fallbackPt.y, width: 4, height: 20)
    }

    private func isBrowserApp(_ app: FrontmostAppInfo) -> Bool {
        for variant in app.nameVariants {
            if Self.browserIdentifiers.contains(variant.lowercased()) {
                return true
            }
        }
        return Self.browserIdentifiers.contains(app.processName.lowercased())
    }
}

// MARK: - Plain Pasteboard Write Helper for Copy Actions

enum MacClipboard {
    static func setPlainText(_ text: String) -> Bool {
        return PasteboardSnapshot.writePlainString(text, to: .general)
    }
}
