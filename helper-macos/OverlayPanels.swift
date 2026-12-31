import AppKit
import CoreGraphics
import Foundation

// MARK: - Color Helpers

private extension NSColor {
    func blended(with other: NSColor, fraction: CGFloat) -> NSColor {
        let a = usingColorSpace(.sRGB) ?? self
        let b = other.usingColorSpace(.sRGB) ?? other
        return a.blended(withFraction: fraction, of: b) ?? a
    }

    var perceivedBrightness: CGFloat {
        let c = usingColorSpace(.sRGB) ?? self
        return 0.299 * c.redComponent + 0.587 * c.greenComponent + 0.114 * c.blueComponent
    }
}

// MARK: - Elevated Rounded Background View

private final class ElevatedBackgroundView: NSView {
    var palette: ThemePalette = ThemePalette.forTheme("dark") {
        didSet { needsDisplay = true }
    }
    var cornerRadius: CGFloat = 10 {
        didSet { needsDisplay = true }
    }
    var onMouseDown: ((NSEvent) -> Void)?
    var onMouseDragged: ((NSEvent) -> Void)?
    var onMouseUp: ((NSEvent) -> Void)?

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        if let handler = onMouseDown {
            handler(event)
        } else {
            super.mouseDown(with: event)
        }
    }

    override func mouseDragged(with event: NSEvent) {
        if let handler = onMouseDragged {
            handler(event)
        } else {
            super.mouseDragged(with: event)
        }
    }

    override func mouseUp(with event: NSEvent) {
        if let handler = onMouseUp {
            handler(event)
        } else {
            super.mouseUp(with: event)
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard bounds.width > 2, bounds.height > 2 else { return }
        NSGraphicsContext.current?.saveGraphicsState()
        let path = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.6, dy: 0.6), xRadius: cornerRadius, yRadius: cornerRadius)
        path.addClip()

        let grad = NSGradient(starting: palette.surfaceTop, ending: palette.surfaceBottom)
        grad?.draw(in: bounds, angle: 90)

        if palette.hasCustomSkin {
            let stripeRect = NSRect(x: 0, y: 0, width: bounds.width, height: 3)
            let stripeGrad = NSGradient(starting: palette.accentTop, ending: palette.accentBg)
            stripeGrad?.draw(in: stripeRect, angle: 0)
        }

        let rimY: CGFloat = palette.hasCustomSkin ? 3.5 : 1.2
        let inset = min(cornerRadius + 2, bounds.width / 4)
        palette.highlightTop.setStroke()
        let rim = NSBezierPath()
        rim.lineWidth = 1.0
        rim.move(to: NSPoint(x: inset, y: rimY))
        rim.line(to: NSPoint(x: max(inset + 1, bounds.width - inset), y: rimY))
        rim.stroke()
        NSGraphicsContext.current?.restoreGraphicsState()

        let borderPath = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.6, dy: 0.6), xRadius: cornerRadius, yRadius: cornerRadius)
        borderPath.lineWidth = 1.2
        palette.border.setStroke()
        borderPath.stroke()
    }
}

// MARK: - Divider View

private final class DividerView: NSView {
    var color: NSColor = .gray {
        didSet { needsDisplay = true }
    }
    var onMouseDown: ((NSEvent) -> Void)?
    var onMouseDragged: ((NSEvent) -> Void)?
    var onMouseUp: ((NSEvent) -> Void)?

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func mouseDown(with event: NSEvent) {
        if let h = onMouseDown { h(event) } else { super.mouseDown(with: event) }
    }
    override func mouseDragged(with event: NSEvent) {
        if let h = onMouseDragged { h(event) } else { super.mouseDragged(with: event) }
    }
    override func mouseUp(with event: NSEvent) {
        if let h = onMouseUp { h(event) } else { super.mouseUp(with: event) }
    }

    override func draw(_ dirtyRect: NSRect) {
        color.setFill()
        bounds.fill()
    }
}

// MARK: - Non-Activating Panel Base

class NonActivatingPanel: NSPanel {
    fileprivate let backgroundView = ElevatedBackgroundView()

    init(contentRect: NSRect, cornerRadius: CGFloat = 10) {
        super.init(
            contentRect: contentRect,
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        level = .popUpMenu
        collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        isOpaque = false
        backgroundColor = .clear
        hasShadow = true
        isFloatingPanel = true
        hidesOnDeactivate = false
        becomesKeyOnlyIfNeeded = true
        isMovable = false
        isMovableByWindowBackground = false
        acceptsMouseMovedEvents = true
        animationBehavior = .none

        backgroundView.cornerRadius = cornerRadius
        backgroundView.frame = NSRect(origin: .zero, size: contentRect.size)
        backgroundView.autoresizingMask = [.width, .height]
        contentView = backgroundView
    }

    override var canBecomeKey: Bool { false }
    override var canBecomeMain: Bool { false }

    func updatePalette(_ palette: ThemePalette, cornerRadius: CGFloat? = nil) {
        backgroundView.palette = palette
        if let r = cornerRadius {
            backgroundView.cornerRadius = r
        }
    }

    func showTopMostNoActivate(origin: NSPoint) {
        setFrameOrigin(origin)
        orderFrontRegardless()
    }

    func moveTopMostNoActivate(origin: NSPoint) {
        setFrameOrigin(origin)
    }

    func containsScreenPoint(_ appKitPoint: NSPoint) -> Bool {
        return isVisible && frame.contains(appKitPoint)
    }

    func containsCgPoint(_ cgPoint: CGPoint) -> Bool {
        return containsScreenPoint(ScreenCoords.cgToAppKit(point: cgPoint))
    }

    static func clampDraggedOrigin(_ proposed: NSPoint, size: CGSize, cursorAppKit: NSPoint) -> NSPoint {
        let screen = ScreenCoords.screen(containingAppKitPoint: cursorAppKit)
        return ScreenCoords.clampOrigin(size: size, preferred: proposed, screen: screen, margin: 4)
    }
}

// MARK: - Pill Button View

private final class PillButtonView: NSView {
    var title: String = "" {
        didSet { needsDisplay = true }
    }
    var font: NSFont = NSFont.systemFont(ofSize: 12, weight: .semibold) {
        didSet { needsDisplay = true }
    }
    var isEnabled: Bool = true {
        didSet {
            if !isEnabled {
                isHovered = false
                isPressed = false
            }
            needsDisplay = true
        }
    }
    var hasHoverIndicator: Bool = false {
        didSet { needsDisplay = true }
    }
    var hoverIndicatorColor: NSColor? {
        didSet { needsDisplay = true }
    }

    private var normalBg: NSColor = .clear
    private var hoverBg: NSColor = .darkGray
    private var normalFg: NSColor = .white
    private var isPrimary: Bool = false
    private var isHovered: Bool = false
    private var isPressed: Bool = false
    private var trackingArea: NSTrackingArea?

    var onClick: (() -> Void)?
    var onHoverEnter: (() -> Void)?
    var onHoverExit: (() -> Void)?
    var onMouseDown: ((NSEvent) -> Void)?
    var onMouseDragged: ((NSEvent) -> Void)?
    var onMouseUp: ((NSEvent) -> Void)?

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let existing = trackingArea {
            removeTrackingArea(existing)
        }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    func styleColors(normalBg: NSColor, hoverBg: NSColor, fg: NSColor, isPrimary: Bool) {
        self.normalBg = normalBg
        self.hoverBg = hoverBg
        self.normalFg = fg
        self.isPrimary = isPrimary
        needsDisplay = true
    }

    func resetHoverVisual() {
        if isHovered || isPressed {
            isHovered = false
            isPressed = false
            needsDisplay = true
        }
    }

    func cancelPressedVisual() {
        if isPressed {
            isPressed = false
            needsDisplay = true
        }
    }

    override func mouseEntered(with event: NSEvent) {
        isHovered = true
        needsDisplay = true
        onHoverEnter?()
    }

    override func mouseExited(with event: NSEvent) {
        isHovered = false
        isPressed = false
        needsDisplay = true
        onHoverExit?()
    }

    override func mouseDown(with event: NSEvent) {
        if isEnabled {
            isPressed = true
            needsDisplay = true
        }
        onMouseDown?(event)
    }

    override func mouseDragged(with event: NSEvent) {
        onMouseDragged?(event)
    }

    override func mouseUp(with event: NSEvent) {
        let wasPressed = isPressed
        isPressed = false
        needsDisplay = true
        onMouseUp?(event)
        if wasPressed && isEnabled {
            let localPt = convert(event.locationInWindow, from: nil)
            if bounds.contains(localPt) {
                onClick?()
            }
        }
    }

    override func resetCursorRects() {
        if isEnabled {
            addCursorRect(bounds, cursor: .pointingHand)
        }
    }

    override func draw(_ dirtyRect: NSRect) {
        guard bounds.width > 2, bounds.height > 2 else { return }
        let rect = bounds.insetBy(dx: 0.5, dy: 0.5)
        let radius = max(6, min(9, rect.height / 3))
        let path = NSBezierPath(roundedRect: rect, xRadius: radius, yRadius: radius)

        let baseBg: NSColor
        if !isEnabled {
            baseBg = normalBg.alphaComponent == 0 ? .clear : normalBg.blended(with: .black, fraction: 0.06)
        } else if isPressed {
            baseBg = hoverBg.alphaComponent == 0 ? .clear : hoverBg.blended(with: .black, fraction: 0.08)
        } else if isHovered {
            baseBg = hoverBg
        } else {
            baseBg = normalBg
        }

        if isPrimary && isEnabled {
            let topGrad = isPressed ? baseBg : baseBg.blended(with: .white, fraction: 0.14)
            NSGradient(starting: topGrad, ending: baseBg)?.draw(in: path, angle: 90)
            NSColor(white: 1.0, alpha: 0.24).setStroke()
            path.lineWidth = 1.0
            path.stroke()
        } else {
            if baseBg.alphaComponent > 0.001 {
                baseBg.setFill()
                path.fill()
            }
            if isHovered && isEnabled {
                let rimCol = baseBg.perceivedBrightness > 0.55
                    ? NSColor(white: 0.0, alpha: 0.18)
                    : NSColor(white: 1.0, alpha: 0.18)
                rimCol.setStroke()
                path.lineWidth = 1.0
                path.stroke()
            }
        }

        let fg = isEnabled ? normalFg : normalFg.withAlphaComponent(0.45)
        let para = NSMutableParagraphStyle()
        para.alignment = .center
        para.lineBreakMode = .byTruncatingTail
        let attrs: [NSAttributedString.Key: Any] = [
            .font: font,
            .foregroundColor: fg,
            .paragraphStyle: para,
        ]
        let textSize = (title as NSString).size(withAttributes: attrs)
        let textY = (bounds.height - textSize.height) / 2 + (isPressed ? 0.5 : 0)
        let textRect = NSRect(x: 2, y: textY, width: max(0, bounds.width - 4), height: textSize.height + 1)
        (title as NSString).draw(in: textRect, withAttributes: attrs)

        if hasHoverIndicator && isEnabled && bounds.width >= 18 && bounds.height >= 16 {
            let baseInd = isPrimary ? normalFg : (hoverIndicatorColor ?? normalFg)
            let alpha: CGFloat = isHovered ? 0.88 : 0.55
            baseInd.withAlphaComponent(alpha).setFill()
            let dot = max(3.0, min(4.0, bounds.height * 0.13))
            let dx = (bounds.width - dot) / 2
            let dy = max(1.5, bounds.height * 0.06)
            NSBezierPath(ovalIn: NSRect(x: dx, y: dy, width: dot, height: dot)).fill()
        }
    }
}

// MARK: - Drag Grip View

private final class DragGripView: NSView {
    private var dotColor: NSColor = .gray
    private var hoverDotColor: NSColor = .white
    private var hoverBg: NSColor = .darkGray
    private var isHovered: Bool = false
    private var trackingArea: NSTrackingArea?

    var onHoverEnter: (() -> Void)?
    var onMouseDown: ((NSEvent) -> Void)?
    var onMouseDragged: ((NSEvent) -> Void)?
    var onMouseUp: ((NSEvent) -> Void)?

    override var isFlipped: Bool { true }
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }

    override func updateTrackingAreas() {
        super.updateTrackingAreas()
        if let existing = trackingArea {
            removeTrackingArea(existing)
        }
        let area = NSTrackingArea(
            rect: bounds,
            options: [.mouseEnteredAndExited, .activeAlways, .inVisibleRect],
            owner: self,
            userInfo: nil
        )
        addTrackingArea(area)
        trackingArea = area
    }

    func styleColors(dotColor: NSColor, hoverDotColor: NSColor, hoverBg: NSColor) {
        self.dotColor = dotColor
        self.hoverDotColor = hoverDotColor
        self.hoverBg = hoverBg
        needsDisplay = true
    }

    override func mouseEntered(with event: NSEvent) {
        isHovered = true
        needsDisplay = true
        onHoverEnter?()
    }

    override func mouseExited(with event: NSEvent) {
        isHovered = false
        needsDisplay = true
    }

    override func mouseDown(with event: NSEvent) {
        onMouseDown?(event)
    }

    override func mouseDragged(with event: NSEvent) {
        onMouseDragged?(event)
    }

    override func mouseUp(with event: NSEvent) {
        onMouseUp?(event)
    }

    override func resetCursorRects() {
        addCursorRect(bounds, cursor: .openHand)
    }

    override func draw(_ dirtyRect: NSRect) {
        if isHovered && bounds.width > 4 && bounds.height > 4 {
            hoverBg.setFill()
            NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: max(4, bounds.width / 3), yRadius: max(4, bounds.width / 3)).fill()
        }
        let dotSize = max(2.0, min(3.0, bounds.width / 5.0))
        let colGap = max(3.0, dotSize + 2.0)
        let rowGap = max(4.0, dotSize + 3.0)
        let totalW = dotSize * 2 + (colGap - dotSize)
        let totalH = dotSize * 3 + (rowGap - dotSize) * 2
        let startX = (bounds.width - totalW) / 2
        let startY = (bounds.height - totalH) / 2

        (isHovered ? hoverDotColor : dotColor).setFill()
        for r in 0..<3 {
            for col in 0..<2 {
                let rect = NSRect(x: startX + CGFloat(col) * colGap, y: startY + CGFloat(r) * rowGap, width: dotSize, height: dotSize)
                NSBezierPath(ovalIn: rect).fill()
            }
        }
    }
}

// MARK: - Pill Restore Snapshot

struct PillRestoreSnapshot {
    let wasVisible: Bool
    let displayMode: PillDisplayMode
    let userMoved: Bool
    let expanded: Bool
    let tokenId: String
    let origin: NSPoint
    let anchorCgRect: CGRect
}

// MARK: - Hover Sub-Action Panel (90% scale)

final class HoverSubActionPanel: NonActivatingPanel {
    private let actionBtn = PillButtonView()
    private var palette: ThemePalette
    private var effectiveTextColor: NSColor
    private(set) var actionId: String = ""
    private var normalLabel: String = ""
    private var speaking = false
    private var copiedFeedback = false

    var onActionClicked: ((String) -> Void)?

    init(theme: String) {
        self.palette = ThemePalette.forTheme(theme)
        self.effectiveTextColor = self.palette.textPrimary
        super.init(contentRect: NSRect(x: 0, y: 0, width: 70, height: 32), cornerRadius: 8)
        actionBtn.onClick = { [weak self] in
            guard let self = self, !self.actionId.isEmpty else { return }
            self.onActionClicked?(self.actionId)
        }
        backgroundView.addSubview(actionBtn)
        applyMetrics(primaryBtnW: 68, primaryBtnH: 28, primaryPad: 4, primaryFontPt: 12.5, fontBold: true)
        applyPalette(palette, textColor: effectiveTextColor)
    }

    func applyMetrics(primaryBtnW: CGFloat, primaryBtnH: CGFloat, primaryPad: CGFloat, primaryFontPt: CGFloat, fontBold: Bool) {
        let hoverW = max(44, (primaryBtnW * 0.90).rounded())
        let hoverH = max(20, (primaryBtnH * 0.90).rounded())
        let hoverPad = max(2, (primaryPad * 0.90).rounded())
        let hoverFontPt = max(9.0, primaryFontPt * 0.90)
        let weight: NSFont.Weight = fontBold ? .semibold : .regular
        actionBtn.font = NSFont.systemFont(ofSize: hoverFontPt, weight: weight)
        let size = NSSize(width: hoverW + hoverPad * 2, height: hoverH + hoverPad * 2)
        setContentSize(size)
        actionBtn.frame = NSRect(x: hoverPad, y: hoverPad, width: hoverW, height: hoverH)
    }

    func applyPalette(_ palette: ThemePalette, textColor: NSColor) {
        self.palette = palette
        self.effectiveTextColor = textColor
        updatePalette(palette, cornerRadius: 8)
        refreshVisual()
    }

    func configureAction(actionId: String, normalLabel: String, enabled: Bool, speaking: Bool, copiedFeedback: Bool) {
        self.actionId = actionId
        self.normalLabel = normalLabel
        self.speaking = speaking
        self.copiedFeedback = copiedFeedback
        actionBtn.isEnabled = enabled
        actionBtn.resetHoverVisual()
        refreshVisual()
    }

    private func refreshVisual() {
        if actionId == "copy" && copiedFeedback {
            actionBtn.title = "已复制 ✓"
            actionBtn.styleColors(normalBg: palette.accentBg, hoverBg: palette.accentHoverBg, fg: palette.accentText, isPrimary: true)
        } else if actionId == "speak" && speaking {
            actionBtn.title = "■ 停止"
            actionBtn.styleColors(normalBg: palette.dangerBg, hoverBg: palette.dangerBg, fg: palette.dangerText, isPrimary: true)
        } else {
            actionBtn.title = normalLabel
            actionBtn.styleColors(normalBg: .clear, hoverBg: palette.hoverBg, fg: effectiveTextColor, isPrimary: false)
        }
    }
}

// MARK: - Action Pill Floating Toolbar

final class ActionPillPanel: NonActivatingPanel {
    static let maxCollapsedButtons = 4
    static let defaultButtonOrder: [String] = [
        "translate", "copy", "screenshot", "explain", "speak", "summary", "optimize_prompt", "screenshot_translate"
    ]
    private static let contextlessOrder: [String] = ["screenshot", "screenshot_translate"]
    private static let validButtonIds: Set<String> = Set(defaultButtonOrder)

    private static let buttonLabels: [String: String] = [
        "translate": "译 翻译",
        "copy": "⎘ 复制",
        "screenshot": "⛶ 截图",
        "explain": "？ 解释",
        "speak": "♪ 朗读",
        "summary": "≡ 总结",
        "optimize_prompt": "✦ 优化",
        "screenshot_translate": "🌐 截译",
    ]

    private static let defaultTooltips: [String: String] = [
        "translate": "翻译选中文本（拖动可移动工具栏）",
        "copy": "复制选中文本并关闭浮栏",
        "screenshot": "进入区域/全屏截图模式",
        "explain": "解释选中术语、代码或内容",
        "speak": "本地离线朗读选中文本",
        "summary": "总结选中内容 (Summary)",
        "optimize_prompt": "提示词优化 (Prompt Optimization)",
        "screenshot_translate": "截图翻译",
    ]

    var onTranslateClicked: ((String) -> Void)?
    var onExplainClicked: ((String) -> Void)?
    var onSummaryClicked: ((String) -> Void)?
    var onOptimizePromptClicked: ((String) -> Void)?
    var onSpeakClicked: ((String) -> Void)?
    var onStopSpeakClicked: (() -> Void)?
    var onCopyClicked: ((String) -> Void)?
    var onScreenshotClicked: ((String) -> Void)?
    var onScreenshotTranslateClicked: ((String) -> Void)?
    var onCopyAutoClosed: (() -> Void)?

    private(set) var activeTokenId: String = ""
    private(set) var hasUserMoved: Bool = false
    private(set) var isDragging: Bool = false
    let hoverPopup: HoverSubActionPanel

    private let dragGrip = DragGripView()
    private let gripDivider = DividerView()
    private let expandDivider = DividerView()
    private let expandBtn = PillButtonView()
    private var buttonsById: [String: PillButtonView] = [:]
    private var dividers: [DividerView] = []

    private var palette: ThemePalette
    private var toolbarScale: Int = 100
    private var fontBold: Bool = true
    private var customTextColor: NSColor?
    private var buttonOrder: [String] = ActionPillPanel.defaultButtonOrder
    private var hoverEnabled: Bool = true
    private var hoverMap: [String: String] = ActionPillPanel.createDefaultHoverMap()
    private(set) var displayMode: PillDisplayMode = .standard
    private var expanded: Bool = false
    private var speaking: Bool = false
    private var copiedFeedback: Bool = false
    private var autoCloseAfterCopy: Bool = false
    private var copyFeedbackSeq: Int = 0
    private var copyFeedbackTimer: Timer?
    private var lastAnchorCgRect: CGRect = .zero

    // Hover state
    private var pendingHoverHostId: String = ""
    private var activeHoverHostId: String = ""
    private var hoverOpenTimer: Timer?
    private var hoverWatchTimer: Timer?
    private var outsideHoverSince: TimeInterval = 0
    private var hoverPinnedForSpeaking: Bool = false
    private var hoverPinnedForCopyToast: Bool = false
    private var copyTriggeredFromHover: Bool = false
    private var copyHoverHostId: String = ""

    // Drag state
    private var dragCandidate = false
    private var dragFromGrip = false
    private var suppressNextClick = false
    private var dragStartMouse: NSPoint = .zero
    private var dragStartOrigin: NSPoint = .zero

    private var effectiveTextColor: NSColor {
        return customTextColor ?? palette.textPrimary
    }

    init(theme: String) {
        self.palette = ThemePalette.forTheme(theme)
        self.hoverPopup = HoverSubActionPanel(theme: theme)
        super.init(contentRect: NSRect(x: 0, y: 0, width: 320, height: 36), cornerRadius: 10)

        dragGrip.toolTip = "按住拖动工具栏，避免遮挡内容"
        dragGrip.onHoverEnter = { [weak self] in self?.cancelPendingHoverOpen() }
        attachDragHandlers(to: backgroundView, isGrip: true)
        attachDragHandlers(toGrip: dragGrip)
        attachDragHandlers(toDivider: gripDivider)
        attachDragHandlers(toDivider: expandDivider)

        backgroundView.addSubview(dragGrip)
        backgroundView.addSubview(gripDivider)
        backgroundView.addSubview(expandDivider)

        for id in Self.defaultButtonOrder {
            let btn = PillButtonView()
            btn.title = Self.buttonLabels[id] ?? id
            btn.toolTip = Self.defaultTooltips[id]
            btn.onHoverEnter = { [weak self] in self?.handlePrimaryHoverEnter(buttonId: id) }
            btn.onHoverExit = { [weak self] in self?.handlePrimaryHoverExit(buttonId: id) }
            btn.onClick = { [weak self] in self?.handleButtonClick(buttonId: id) }
            attachDragHandlers(toButton: btn)
            buttonsById[id] = btn
            backgroundView.addSubview(btn)
        }

        expandBtn.title = "»"
        expandBtn.onHoverEnter = { [weak self] in self?.cancelPendingHoverOpen() }
        expandBtn.onClick = { [weak self] in
            guard let self = self else { return }
            if self.consumeSuppressedClick() { return }
            self.toggleExpanded()
        }
        attachDragHandlers(toButton: expandBtn)
        backgroundView.addSubview(expandBtn)

        for _ in 0..<(Self.defaultButtonOrder.count - 1) {
            let div = DividerView()
            attachDragHandlers(toDivider: div)
            dividers.append(div)
            backgroundView.addSubview(div)
        }

        hoverPopup.onActionClicked = { [weak self] actionId in
            self?.handleHoverActionClicked(actionId)
        }

        updateExpandButtonVisual()
        applyScale(100)
        applyPalette(palette)
    }

    deinit {
        copyFeedbackTimer?.invalidate()
        hoverOpenTimer?.invalidate()
        hoverWatchTimer?.invalidate()
    }

    // MARK: Normalization

    static func createDefaultHoverMap() -> [String: String] {
        return [
            "translate": "speak",
            "explain": "summary",
            "copy": "optimize_prompt",
            "screenshot": "screenshot_translate",
        ]
    }

    static func normalizeButtonOrder(_ raw: [String]?) -> [String] {
        var out: [String] = []
        var seen = Set<String>()
        if let raw = raw {
            for item in raw {
                let clean = item.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
                if validButtonIds.contains(clean) && seen.insert(clean).inserted {
                    out.append(clean)
                }
            }
        }
        for id in defaultButtonOrder {
            if seen.insert(id).inserted {
                out.append(id)
            }
        }
        return out
    }

    static func normalizeHoverMap(_ raw: [String: Any]?) -> [String: String] {
        var out: [String: String] = [:]
        guard let raw = raw else { return out }
        for (k, v) in raw {
            let host = k.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let sub = String(describing: v).trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !sub.isEmpty, validButtonIds.contains(host), validButtonIds.contains(sub), host != sub else {
                continue
            }
            out[host] = sub
        }
        return out
    }

    static func normalizeHoverMap(_ raw: [String: String]?) -> [String: String] {
        var out: [String: String] = [:]
        guard let raw = raw else { return out }
        for (k, v) in raw {
            let host = k.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            let sub = v.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            guard !sub.isEmpty, validButtonIds.contains(host), validButtonIds.contains(sub), host != sub else {
                continue
            }
            out[host] = sub
        }
        return out
    }

    // MARK: Public API

    func applyConfig(_ config: HelperConfig) {
        applyScale(config.toolbarScale)
        applyButtonOrder(config.toolbarOrder)
        applyHoverConfig(enabled: config.toolbarHoverEnabled, map: config.toolbarHoverMap)
        let activePalette = config.activePalette ?? ThemePalette.forTheme(config.theme)
        applyPalette(activePalette)
        applyTypography(fontBold: config.toolbarFontBold, textColorHex: config.toolbarTextColor)
    }

    func applyScale(_ scale: Int) {
        toolbarScale = ScaleBounds.clampToolbar(scale)
        relayout()
    }

    func applyButtonOrder(_ rawOrder: [String]) {
        buttonOrder = Self.normalizeButtonOrder(rawOrder)
        updateExpandButtonVisual()
        relayout()
        reconcileSpeakingStopVisibility()
        refreshHoverIndicators()
    }

    func applyHoverConfig(enabled: Bool, map: [String: String]) {
        hoverEnabled = enabled
        hoverMap = Self.normalizeHoverMap(map)
        if speaking && isVisible && displayMode == .standard {
            reconcileSpeakingStopVisibility()
        } else if !hoverEnabled {
            closeHoverPopup(force: true)
        } else if hoverPopup.isVisible && !hoverPinnedForSpeaking && !hoverPinnedForCopyToast {
            if !activeHoverHostId.isEmpty, let sub = effectiveHoverSubAction(for: activeHoverHostId) {
                showHoverPopup(hostId: activeHoverHostId, subActionId: sub)
            } else {
                closeHoverPopup(force: false)
            }
        }
        refreshHoverIndicators()
    }

    func applyTypography(fontBold: Bool, textColorHex: String) {
        self.fontBold = fontBold
        if !textColorHex.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
           let parsed = ThemePalette.tryParseHexColor(textColorHex) {
            self.customTextColor = parsed.withAlphaComponent(1.0)
        } else {
            self.customTextColor = nil
        }
        relayout()
        applyPalette(palette)
    }

    func applyPalette(_ palette: ThemePalette) {
        self.palette = palette
        updatePalette(palette, cornerRadius: 10)
        gripDivider.color = palette.divider
        expandDivider.color = palette.divider
        for div in dividers {
            div.color = palette.divider
        }
        let fg = effectiveTextColor
        dragGrip.styleColors(dotColor: palette.textMuted, hoverDotColor: fg, hoverBg: palette.hoverBg)
        for id in ["translate", "explain", "summary", "optimize_prompt", "screenshot", "screenshot_translate"] {
            buttonsById[id]?.styleColors(normalBg: .clear, hoverBg: palette.hoverBg, fg: fg, isPrimary: false)
        }
        updateExpandButtonVisual()
        updateSpeakButtonVisual()
        updateCopyButtonVisual()
        hoverPopup.applyPalette(palette, textColor: fg)
        refreshHoverIndicators()
    }

    func toggleExpanded() {
        setExpanded(!expanded)
    }

    func setExpanded(_ nextExpanded: Bool) {
        let activeOrder = effectiveButtonOrder()
        var next = activeOrder.count > maxCollapsedCount() && nextExpanded
        if !next && speaking && isVisible && displayMode == .selectAllCompact && !isActionButtonShown("speak") {
            next = true
        }
        guard expanded != next else { return }
        expanded = next
        closeHoverPopup(force: true)
        updateExpandButtonVisual()
        relayout()
        refreshHoverIndicators()
        if !expanded && speaking && isVisible && displayMode == .standard && !isActionButtonShown("speak") && hoverEnabled {
            if let hostId = visibleHostForHoverTarget("speak") {
                hoverPinnedForSpeaking = true
                showHoverPopup(hostId: hostId, subActionId: "speak")
            }
        }
    }

    func showForOffer(tokenId: String, anchorCgRect: CGRect, selectAllCompact: Bool = false) {
        speaking = false
        let mode: PillDisplayMode = selectAllCompact ? .selectAllCompact : .standard
        resetShowState(tokenId: tokenId, displayMode: mode, expanded: false, userMoved: false, anchorCgRect: anchorCgRect)
        updateSpeakButtonVisual()
        updateCopyButtonVisual()
        relayout()
        refreshHoverIndicators()
        let origin = ScreenCoords.placeNearAnchor(size: frame.size, anchorCgRect: anchorCgRect, preferAbove: true, gap: 10, margin: 8)
        showTopMostNoActivate(origin: origin)
    }

    func showForContextless(cgPoint: CGPoint) {
        speaking = false
        let anchor = CGRect(x: cgPoint.x, y: cgPoint.y, width: 4, height: 20)
        resetShowState(tokenId: "", displayMode: .contextless, expanded: false, userMoved: false, anchorCgRect: anchor)
        updateSpeakButtonVisual()
        relayout()
        refreshHoverIndicators()
        let origin = ScreenCoords.placeNearAnchor(size: frame.size, anchorCgRect: anchor, preferAbove: true, gap: 10, margin: 8)
        showTopMostNoActivate(origin: origin)
    }

    func captureRestoreSnapshot() -> PillRestoreSnapshot {
        return PillRestoreSnapshot(
            wasVisible: isVisible,
            displayMode: displayMode,
            userMoved: hasUserMoved,
            expanded: expanded,
            tokenId: activeTokenId,
            origin: frame.origin,
            anchorCgRect: lastAnchorCgRect
        )
    }

    func restoreSnapshot(_ snap: PillRestoreSnapshot?) {
        guard let snap = snap, snap.wasVisible else { return }
        activeTokenId = snap.tokenId
        displayMode = snap.displayMode
        expanded = snap.expanded
        hasUserMoved = snap.userMoved
        lastAnchorCgRect = snap.anchorCgRect
        updateExpandButtonVisual()
        relayout()
        refreshHoverIndicators()
        let origin = ScreenCoords.clampOrigin(
            size: frame.size,
            preferred: snap.origin,
            screen: ScreenCoords.screen(containingAppKitPoint: snap.origin),
            margin: 4
        )
        showTopMostNoActivate(origin: origin)
    }

    override func containsScreenPoint(_ appKitPoint: NSPoint) -> Bool {
        if super.containsScreenPoint(appKitPoint) {
            return true
        }
        return hoverPopup.containsScreenPoint(appKitPoint)
    }

    func closeHoverPopup() {
        closeHoverPopup(force: true)
    }

    func clearPendingHoverCopyTarget() {
        copyTriggeredFromHover = false
        copyHoverHostId = ""
    }

    func showCopiedFeedbackAndAutoClose(delayMs: Int = 500) {
        copyFeedbackSeq += 1
        let seq = copyFeedbackSeq
        copiedFeedback = true
        autoCloseAfterCopy = true
        updateCopyButtonVisual()

        if copyTriggeredFromHover && !copyHoverHostId.isEmpty && !expanded && displayMode == .standard {
            hoverPinnedForCopyToast = true
            showHoverPopup(hostId: copyHoverHostId, subActionId: "copy")
        }

        copyFeedbackTimer?.invalidate()
        copyFeedbackTimer = Timer.scheduledTimer(withTimeInterval: Double(max(120, delayMs)) / 1000.0, repeats: false) { [weak self] _ in
            guard let self = self, self.copyFeedbackSeq == seq else { return }
            let shouldHide = self.autoCloseAfterCopy
            self.copiedFeedback = false
            self.autoCloseAfterCopy = false
            self.hoverPinnedForCopyToast = false
            self.copyTriggeredFromHover = false
            self.copyHoverHostId = ""
            self.updateCopyButtonVisual()
            self.hoverPopup.orderOut(nil)
            if shouldHide && self.isVisible {
                self.orderOut(nil)
                self.onCopyAutoClosed?()
            }
        }
    }

    func setSpeakingState(_ speaking: Bool) {
        self.speaking = speaking
        updateSpeakButtonVisual()
        if speaking {
            reconcileSpeakingStopVisibility()
        } else if hoverPinnedForSpeaking {
            hoverPinnedForSpeaking = false
            closeHoverPopup(force: true)
        }
    }

    // MARK: Internal Layout & State

    private func resetShowState(tokenId: String, displayMode: PillDisplayMode, expanded: Bool, userMoved: Bool, anchorCgRect: CGRect) {
        activeTokenId = tokenId
        self.displayMode = displayMode
        self.expanded = expanded
        self.hasUserMoved = userMoved
        self.lastAnchorCgRect = anchorCgRect
        suppressNextClick = false
        dragCandidate = false
        isDragging = false
        dragFromGrip = false
        resetCopyFeedbackState()
        closeHoverPopup(force: true)
        updateExpandButtonVisual()
    }

    private func resetCopyFeedbackState() {
        copyFeedbackSeq += 1
        copiedFeedback = false
        autoCloseAfterCopy = false
        hoverPinnedForCopyToast = false
        copyTriggeredFromHover = false
        copyHoverHostId = ""
        copyFeedbackTimer?.invalidate()
        copyFeedbackTimer = nil
    }

    private func effectiveButtonOrder() -> [String] {
        switch displayMode {
        case .contextless:
            return Self.contextlessOrder
        case .selectAllCompact:
            return ["translate", "optimize_prompt"] + buttonOrder.filter { $0 != "translate" && $0 != "optimize_prompt" }
        case .standard:
            return buttonOrder
        }
    }

    private func maxCollapsedCount() -> Int {
        switch displayMode {
        case .selectAllCompact:
            return 2
        case .contextless, .standard:
            return Self.maxCollapsedButtons
        }
    }

    private func isActionButtonShown(_ actionId: String) -> Bool {
        guard let btn = buttonsById[actionId] else { return false }
        return !btn.isHidden
    }

    private func relayout() {
        let s = CGFloat(toolbarScale) / 100.0
        let h = (36 * s).rounded()
        let pad = max(3, (4 * s).rounded())
        let gripW = max(12, (15 * s).rounded())
        let btnW = ((fontBold ? 72 : 68) * s).rounded()
        let expandW = max(24, (28 * s).rounded())
        let btnH = h - pad * 2
        let sepGap = max(2, (2 * s).rounded())
        let sepInset = (5 * s).rounded()
        let sepH = max(8, btnH - sepInset * 2)
        let fontPt = max(9.5, 12.0 * s)
        let fontWeight: NSFont.Weight = fontBold ? .semibold : .regular
        let font = NSFont.systemFont(ofSize: fontPt, weight: fontWeight)

        for btn in buttonsById.values {
            btn.font = font
            btn.isHidden = true
        }
        expandBtn.font = font
        for div in dividers {
            div.isHidden = true
        }

        dragGrip.frame = NSRect(x: pad, y: pad, width: gripW, height: btnH)
        let afterGripX = pad + gripW + sepGap
        gripDivider.frame = NSRect(x: afterGripX, y: pad + sepInset, width: 1, height: sepH)
        var x = afterGripX + 1 + sepGap

        let order = effectiveButtonOrder()
        let maxCollapsed = maxCollapsedCount()
        let hasOverflow = order.count > maxCollapsed
        let visibleCount = (!hasOverflow || expanded) ? order.count : maxCollapsed

        for i in 0..<visibleCount {
            let id = order[i]
            guard let btn = buttonsById[id] else { continue }
            btn.isHidden = false
            btn.frame = NSRect(x: x, y: pad, width: btnW, height: btnH)
            x += btnW
            if i < visibleCount - 1 && i < dividers.count {
                x += sepGap
                dividers[i].isHidden = false
                dividers[i].frame = NSRect(x: x, y: pad + sepInset, width: 1, height: sepH)
                x += 1 + sepGap
            }
        }

        if hasOverflow {
            x += sepGap
            expandDivider.isHidden = false
            expandDivider.frame = NSRect(x: x, y: pad + sepInset, width: 1, height: sepH)
            x += 1 + sepGap
            expandBtn.isHidden = false
            expandBtn.frame = NSRect(x: x, y: pad, width: expandW, height: btnH)
            x += expandW
        } else {
            expandDivider.isHidden = true
            expandBtn.isHidden = true
        }

        let newSize = NSSize(width: x + pad, height: h)
        setContentSize(newSize)
        hoverPopup.applyMetrics(primaryBtnW: btnW, primaryBtnH: btnH, primaryPad: pad, primaryFontPt: fontPt, fontBold: fontBold)

        if isVisible {
            let clamped = ScreenCoords.clampOrigin(
                size: newSize,
                preferred: frame.origin,
                screen: ScreenCoords.screen(containingAppKitPoint: frame.origin),
                margin: 4
            )
            setFrameOrigin(clamped)
        }
        if hoverPopup.isVisible && !expanded && !activeHoverHostId.isEmpty,
           let hostBtn = buttonsById[activeHoverHostId], !hostBtn.isHidden {
            hoverPopup.showTopMostNoActivate(origin: computeHoverPopupOrigin(for: hostBtn))
        }
    }

    private func updateExpandButtonVisual() {
        let hiddenCount = max(0, effectiveButtonOrder().count - maxCollapsedCount())
        if expanded {
            expandBtn.title = "«"
            expandBtn.toolTip = "收起扩展选项"
            expandBtn.styleColors(normalBg: palette.hoverBg, hoverBg: palette.border, fg: effectiveTextColor, isPrimary: false)
        } else {
            expandBtn.title = "»"
            expandBtn.toolTip = "展开其余 \(hiddenCount) 个选项"
            expandBtn.styleColors(normalBg: .clear, hoverBg: palette.hoverBg, fg: effectiveTextColor, isPrimary: false)
        }
    }

    private func updateSpeakButtonVisual() {
        guard let btn = buttonsById["speak"] else { return }
        if speaking {
            btn.title = "■ 停止"
            btn.styleColors(normalBg: palette.dangerBg, hoverBg: palette.dangerBg, fg: palette.dangerText, isPrimary: true)
        } else {
            btn.title = Self.buttonLabels["speak"] ?? "♪ 朗读"
            btn.styleColors(normalBg: .clear, hoverBg: palette.hoverBg, fg: effectiveTextColor, isPrimary: false)
        }
        if hoverPopup.isVisible && hoverPopup.actionId == "speak" {
            hoverPopup.configureAction(actionId: "speak", normalLabel: Self.buttonLabels["speak"] ?? "♪ 朗读", enabled: true, speaking: speaking, copiedFeedback: false)
        }
    }

    private func updateCopyButtonVisual() {
        guard let btn = buttonsById["copy"] else { return }
        if copiedFeedback && !copyTriggeredFromHover {
            btn.title = "已复制 ✓"
            btn.styleColors(normalBg: palette.accentBg, hoverBg: palette.accentHoverBg, fg: palette.accentText, isPrimary: true)
        } else {
            btn.title = Self.buttonLabels["copy"] ?? "⎘ 复制"
            btn.styleColors(normalBg: .clear, hoverBg: palette.hoverBg, fg: effectiveTextColor, isPrimary: false)
        }
    }

    private func handleButtonClick(buttonId: String) {
        if consumeSuppressedClick() { return }
        if copiedFeedback && autoCloseAfterCopy { return }

        if buttonId == "copy" {
            copyTriggeredFromHover = false
            copyHoverHostId = ""
        }
        closeHoverPopup(force: true)
        dispatchAction(buttonId)
    }

    private func handleHoverActionClicked(_ actionId: String) {
        if copiedFeedback && autoCloseAfterCopy { return }
        if actionId == "copy" {
            copyTriggeredFromHover = true
            copyHoverHostId = activeHoverHostId
        } else {
            closeHoverPopup(force: true)
        }
        dispatchAction(actionId)
    }

    private func dispatchAction(_ actionId: String) {
        switch actionId {
        case "translate": onTranslateClicked?(activeTokenId)
        case "explain": onExplainClicked?(activeTokenId)
        case "summary": onSummaryClicked?(activeTokenId)
        case "optimize_prompt": onOptimizePromptClicked?(activeTokenId)
        case "speak":
            if speaking {
                onStopSpeakClicked?()
            } else {
                onSpeakClicked?(activeTokenId)
            }
        case "copy": onCopyClicked?(activeTokenId)
        case "screenshot": onScreenshotClicked?(activeTokenId)
        case "screenshot_translate": onScreenshotTranslateClicked?(activeTokenId)
        default: break
        }
    }

    // MARK: Hover Sub-Action State Machine

    private func effectiveHoverSubAction(for hostId: String) -> String? {
        guard hoverEnabled, !expanded else { return nil }
        if displayMode == .selectAllCompact {
            return nil
        }
        guard let sub = hoverMap[hostId], !sub.isEmpty, sub != hostId else { return nil }
        if displayMode == .contextless && !(sub == "screenshot" || sub == "screenshot_translate") {
            return nil
        }
        if isActionButtonShown(sub) {
            return nil
        }
        return sub
    }

    private func visibleHostForHoverTarget(_ targetId: String) -> String? {
        for id in effectiveButtonOrder() {
            guard let btn = buttonsById[id], !btn.isHidden else { continue }
            if effectiveHoverSubAction(for: id) == targetId {
                return id
            }
        }
        return nil
    }

    private func refreshHoverIndicators() {
        for (id, btn) in buttonsById {
            let sub = effectiveHoverSubAction(for: id)
            btn.hasHoverIndicator = (sub != nil)
            btn.hoverIndicatorColor = effectiveTextColor
            if let sub = sub, let subLabel = Self.buttonLabels[sub] {
                let baseTip = Self.defaultTooltips[id] ?? ""
                btn.toolTip = "\(baseTip)（悬停可快捷触发：\(subLabel)）"
            } else {
                btn.toolTip = Self.defaultTooltips[id]
            }
        }
    }

    private func handlePrimaryHoverEnter(buttonId: String) {
        guard !isDragging else { return }
        if hoverPinnedForCopyToast { return }
        if hoverPinnedForSpeaking {
            return
        }
        guard let sub = effectiveHoverSubAction(for: buttonId) else {
            cancelPendingHoverOpen()
            return
        }
        outsideHoverSince = 0
        if hoverPopup.isVisible && activeHoverHostId == buttonId && hoverPopup.actionId == sub {
            return
        }
        pendingHoverHostId = buttonId
        hoverOpenTimer?.invalidate()
        hoverOpenTimer = Timer.scheduledTimer(withTimeInterval: 0.12, repeats: false) { [weak self] _ in
            guard let self = self, !self.isDragging else { return }
            let hostId = self.pendingHoverHostId
            self.pendingHoverHostId = ""
            guard !hostId.isEmpty, let subAction = self.effectiveHoverSubAction(for: hostId) else { return }
            self.showHoverPopup(hostId: hostId, subActionId: subAction)
        }
    }

    private func handlePrimaryHoverExit(buttonId: String) {
        if pendingHoverHostId == buttonId {
            cancelPendingHoverOpen()
        }
    }

    private func cancelPendingHoverOpen() {
        pendingHoverHostId = ""
        hoverOpenTimer?.invalidate()
        hoverOpenTimer = nil
    }

    private func showHoverPopup(hostId: String, subActionId: String) {
        guard let hostBtn = buttonsById[hostId], !hostBtn.isHidden, isVisible else { return }
        activeHoverHostId = hostId
        let label = Self.buttonLabels[subActionId] ?? subActionId
        hoverPopup.configureAction(
            actionId: subActionId,
            normalLabel: label,
            enabled: true,
            speaking: speaking && subActionId == "speak",
            copiedFeedback: copiedFeedback && subActionId == "copy"
        )
        let origin = computeHoverPopupOrigin(for: hostBtn)
        hoverPopup.showTopMostNoActivate(origin: origin)
        outsideHoverSince = 0
        if hoverWatchTimer == nil {
            hoverWatchTimer = Timer.scheduledTimer(withTimeInterval: 0.04, repeats: true) { [weak self] _ in
                self?.onHoverWatchTick()
            }
        }
    }

    private func computeHoverPopupOrigin(for hostBtn: NSView) -> NSPoint {
        let hostRectInWindow = hostBtn.convert(hostBtn.bounds, to: nil)
        let hostScreen = convertToScreen(hostRectInWindow)
        let screen = ScreenCoords.screen(containingAppKitPoint: NSPoint(x: hostScreen.midX, y: hostScreen.midY))
        let vis = screen.visibleFrame
        let gap: CGFloat = 4
        let size = hoverPopup.frame.size
        var x = hostScreen.midX - size.width / 2
        x = max(vis.minX + 4, min(vis.maxX - size.width - 4, x))
        let yAbove = hostScreen.maxY + gap
        let yBelow = hostScreen.minY - size.height - gap
        let y = (yAbove + size.height <= vis.maxY - 4) ? yAbove : max(vis.minY + 4, yBelow)
        return NSPoint(x: x, y: y)
    }

    private func onHoverWatchTick() {
        guard isVisible, hoverPopup.isVisible else {
            closeHoverPopup(force: true)
            return
        }
        if hoverPinnedForSpeaking || hoverPinnedForCopyToast {
            outsideHoverSince = 0
            return
        }
        guard let hostBtn = buttonsById[activeHoverHostId], !hostBtn.isHidden else {
            closeHoverPopup(force: true)
            return
        }
        let mouse = NSEvent.mouseLocation
        let hostRect = convertToScreen(hostBtn.convert(hostBtn.bounds, to: nil)).insetBy(dx: -2, dy: -2)
        let popRect = hoverPopup.frame.insetBy(dx: -2, dy: -2)
        let minX = min(hostRect.minX, popRect.minX)
        let maxX = max(hostRect.maxX, popRect.maxX)
        let minY = min(hostRect.maxY, popRect.maxY)
        let maxY = max(hostRect.minY, popRect.minY)
        let bridgeCorridor = NSRect(x: minX, y: min(minY, maxY), width: maxX - minX, height: abs(maxY - minY))

        if hostRect.contains(mouse) || popRect.contains(mouse) || bridgeCorridor.contains(mouse) {
            outsideHoverSince = 0
            return
        }

        let now = ProcessInfo.processInfo.systemUptime
        if outsideHoverSince == 0 {
            outsideHoverSince = now
            return
        }
        if now - outsideHoverSince >= 0.12 {
            closeHoverPopup(force: false)
        }
    }

    private func closeHoverPopup(force: Bool) {
        cancelPendingHoverOpen()
        if !force && (hoverPinnedForSpeaking || hoverPinnedForCopyToast) {
            return
        }
        hoverWatchTimer?.invalidate()
        hoverWatchTimer = nil
        outsideHoverSince = 0
        activeHoverHostId = ""
        hoverPinnedForSpeaking = false
        if force {
            hoverPinnedForCopyToast = false
        }
        hoverPopup.orderOut(nil)
    }

    private func reconcileSpeakingStopVisibility() {
        guard speaking, isVisible, displayMode == .standard else { return }
        if isActionButtonShown("speak") {
            if hoverPinnedForSpeaking || (hoverPopup.isVisible && hoverPopup.actionId == "speak") {
                closeHoverPopup(force: true)
            }
            return
        }
        if !expanded && hoverEnabled, let hostId = visibleHostForHoverTarget("speak") {
            cancelPendingHoverOpen()
            hoverPinnedForSpeaking = true
            showHoverPopup(hostId: hostId, subActionId: "speak")
        } else {
            closeHoverPopup(force: true)
            setExpanded(true)
        }
    }

    // MARK: Drag Support

    private func consumeSuppressedClick() -> Bool {
        if suppressNextClick {
            suppressNextClick = false
            return true
        }
        return false
    }

    private func attachDragHandlers(to view: ElevatedBackgroundView, isGrip: Bool) {
        view.onMouseDown = { [weak self] _ in self?.beginDrag(isGrip: isGrip) }
        view.onMouseDragged = { [weak self] _ in self?.updateDrag(sourceBtn: nil) }
        view.onMouseUp = { [weak self] _ in self?.endDrag() }
    }

    private func attachDragHandlers(toGrip view: DragGripView) {
        view.onMouseDown = { [weak self] _ in self?.beginDrag(isGrip: true) }
        view.onMouseDragged = { [weak self] _ in self?.updateDrag(sourceBtn: nil) }
        view.onMouseUp = { [weak self] _ in self?.endDrag() }
    }

    private func attachDragHandlers(toDivider view: DividerView) {
        view.onMouseDown = { [weak self] _ in self?.beginDrag(isGrip: true) }
        view.onMouseDragged = { [weak self] _ in self?.updateDrag(sourceBtn: nil) }
        view.onMouseUp = { [weak self] _ in self?.endDrag() }
    }

    private func attachDragHandlers(toButton btn: PillButtonView) {
        btn.onMouseDown = { [weak self] _ in self?.beginDrag(isGrip: false) }
        btn.onMouseDragged = { [weak self, weak btn] _ in self?.updateDrag(sourceBtn: btn) }
        btn.onMouseUp = { [weak self] _ in self?.endDrag() }
    }

    private func beginDrag(isGrip: Bool) {
        suppressNextClick = false
        dragCandidate = true
        isDragging = false
        dragFromGrip = isGrip
        dragStartMouse = NSEvent.mouseLocation
        dragStartOrigin = frame.origin
    }

    private func updateDrag(sourceBtn: PillButtonView?) {
        guard dragCandidate else { return }
        let cur = NSEvent.mouseLocation
        let dx = cur.x - dragStartMouse.x
        let dy = cur.y - dragStartMouse.y
        if !isDragging {
            let threshold: CGFloat = dragFromGrip ? 2 : 6
            if abs(dx) < threshold && abs(dy) < threshold { return }
            isDragging = true
            suppressNextClick = true
            hasUserMoved = true
            closeHoverPopup(force: false)
            sourceBtn?.cancelPressedVisual()
        }
        let proposed = NSPoint(x: dragStartOrigin.x + dx, y: dragStartOrigin.y + dy)
        let clamped = Self.clampDraggedOrigin(proposed, size: frame.size, cursorAppKit: cur)
        moveTopMostNoActivate(origin: clamped)
    }

    private func endDrag() {
        let wasDragging = isDragging
        dragCandidate = false
        isDragging = false
        dragFromGrip = false
        if wasDragging && hoverPinnedForSpeaking && speaking && isVisible && displayMode == .standard && !expanded && !isActionButtonShown("speak") && hoverEnabled {
            if let hostId = visibleHostForHoverTarget("speak") {
                showHoverPopup(hostId: hostId, subActionId: "speak")
            }
        }
    }
}

// MARK: - Speak Menu Panel

final class SpeakMenuPanel: NonActivatingPanel {
    private let sourceBtn = PillButtonView()
    private let translationBtn = PillButtonView()
    private var palette: ThemePalette
    private var toolbarScale: Int = 100
    private var sourceAvailable: Bool = true
    private var activeTarget: String = ""
    private var resultNoun: String = "译文"
    private var isLoading: Bool = false

    var onPlaySourceClicked: (() -> Void)?
    var onPlayTranslationClicked: (() -> Void)?

    init(theme: String) {
        self.palette = ThemePalette.forTheme(theme)
        super.init(contentRect: NSRect(x: 0, y: 0, width: 124, height: 68), cornerRadius: 8)
        sourceBtn.onClick = { [weak self] in self?.onPlaySourceClicked?() }
        translationBtn.onClick = { [weak self] in self?.onPlayTranslationClicked?() }
        backgroundView.addSubview(sourceBtn)
        backgroundView.addSubview(translationBtn)
        applyScale(100)
        applyPalette(palette)
    }

    func applyScale(_ scale: Int) {
        toolbarScale = ScaleBounds.clampToolbar(scale)
        let s = CGFloat(toolbarScale) / 100.0
        let pad = max(4, (5 * s).rounded())
        let gap = max(2, (3 * s).rounded())
        let rowW = (114 * s).rounded()
        let rowH = (28 * s).rounded()
        let font = NSFont.systemFont(ofSize: max(10.0, 12.0 * s), weight: .regular)
        sourceBtn.font = font
        translationBtn.font = font
        if sourceAvailable {
            setContentSize(NSSize(width: rowW + pad * 2, height: rowH * 2 + pad * 2 + gap))
            sourceBtn.isHidden = false
            sourceBtn.frame = NSRect(x: pad, y: pad, width: rowW, height: rowH)
            translationBtn.frame = NSRect(x: pad, y: pad + rowH + gap, width: rowW, height: rowH)
        } else {
            setContentSize(NSSize(width: rowW + pad * 2, height: rowH + pad * 2))
            sourceBtn.isHidden = true
            translationBtn.frame = NSRect(x: pad, y: pad, width: rowW, height: rowH)
        }
    }

    func setSourceAvailable(_ available: Bool) {
        guard sourceAvailable != available else { return }
        sourceAvailable = available
        applyScale(toolbarScale)
    }

    func applyPalette(_ palette: ThemePalette) {
        self.palette = palette
        updatePalette(palette, cornerRadius: 8)
        refreshVisuals()
    }

    func setResultNoun(_ noun: String) {
        resultNoun = noun.isEmpty ? "译文" : noun
        refreshVisuals()
    }

    func setPlaybackState(activeTarget: String, loading: Bool, hasSource: Bool, hasTranslation: Bool) {
        self.activeTarget = activeTarget
        self.isLoading = loading
        sourceBtn.isEnabled = sourceAvailable && hasSource
        translationBtn.isEnabled = hasTranslation
        refreshVisuals()
    }

    private func refreshVisuals() {
        styleRow(sourceBtn, noun: "原文", active: activeTarget == "source")
        styleRow(translationBtn, noun: resultNoun, active: activeTarget == "translation")
    }

    private func styleRow(_ btn: PillButtonView, noun: String, active: Bool) {
        if active && isLoading {
            btn.title = "⏳ 准备\(noun)…"
            btn.styleColors(normalBg: palette.accentBg, hoverBg: palette.accentHoverBg, fg: palette.accentText, isPrimary: true)
        } else if active {
            btn.title = "■ 停止\(noun)"
            btn.styleColors(normalBg: palette.dangerBg, hoverBg: palette.dangerBg, fg: palette.dangerText, isPrimary: true)
        } else {
            btn.title = "🔊 播放\(noun)"
            btn.styleColors(normalBg: .clear, hoverBg: palette.hoverBg, fg: palette.textPrimary, isPrimary: false)
        }
    }
}

// MARK: - Non-Activating Language Picker Panel

final class LangPickerPanel: NonActivatingPanel {
    private var buttons: [PillButtonView] = []
    private var palette: ThemePalette

    var onLanguageSelected: ((LanguageOption) -> Void)?

    init(theme: String) {
        self.palette = ThemePalette.forTheme(theme)
        super.init(contentRect: NSRect(x: 0, y: 0, width: 250, height: 112), cornerRadius: 8)
    }

    func rebuild(languages: [LanguageOption], selectedCode: String, palette: ThemePalette, scale: Int) {
        self.palette = palette
        updatePalette(palette, cornerRadius: 8)
        for btn in buttons {
            btn.removeFromSuperview()
        }
        buttons.removeAll()

        let s = CGFloat(ScaleBounds.clampToolbar(scale)) / 100.0
        let cols = 2
        let pad = max(4, (6 * s).rounded())
        let width = (250 * s).rounded()
        let itemW = max(44, (width - pad * CGFloat(cols + 1)) / CGFloat(cols))
        let itemH = (24 * s).rounded()
        let rows = max(1, (languages.count + cols - 1) / cols)
        let height = pad + CGFloat(rows) * (itemH + pad)
        let font = NSFont.systemFont(ofSize: max(9.5, 11.5 * s), weight: .regular)

        setContentSize(NSSize(width: width, height: height))
        for (i, opt) in languages.enumerated() {
            let r = i / cols
            let c = i % cols
            let btn = PillButtonView()
            btn.font = font
            btn.title = opt.label
            btn.frame = NSRect(x: pad + CGFloat(c) * (itemW + pad), y: pad + CGFloat(r) * (itemH + pad), width: itemW, height: itemH)
            let isActive = opt.code.lowercased() == selectedCode.lowercased()
            if isActive {
                btn.styleColors(normalBg: palette.accentBg, hoverBg: palette.accentHoverBg, fg: palette.accentText, isPrimary: true)
            } else {
                btn.styleColors(normalBg: palette.surface, hoverBg: palette.hoverBg, fg: palette.textPrimary, isPrimary: false)
            }
            btn.onClick = { [weak self] in
                self?.onLanguageSelected?(opt)
            }
            backgroundView.addSubview(btn)
            buttons.append(btn)
        }
    }
}

// MARK: - Selectable Read-Only Text View

private final class CardTextView: NSTextView {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

// MARK: - Result Card Panel

final class ResultCardPanel: NonActivatingPanel {
    var onRetranslateRequested: ((String, String) -> Void)?
    var onReplaceRequested: ((String, String) -> Void)?
    var onSwitchEngineRequested: ((String, String) -> Void)?
    var onRetryRequested: ((String) -> Void)?
    var onOpenSettingsRequested: ((String) -> Void)?
    var onRequestAccessibility: (() -> Void)?
    var onSpeakSourceRequested: ((String) -> Void)?
    var onSpeakTranslationRequested: ((String) -> Void)?
    var onStopSpeakRequested: (() -> Void)?
    var onCloseRequested: ((String) -> Void)?
    var onFontScaleChanged: ((Int) -> Void)?

    private(set) var activeTokenId: String = ""
    let speakMenu: SpeakMenuPanel
    let langPicker: LangPickerPanel

    private let sourceLabel = NSTextField(labelWithString: "自动检测 →")
    private let targetBtn = PillButtonView()
    private let statusLabel = NSTextField(labelWithString: "")
    private let closeBtn = PillButtonView()
    private let headerSep = DividerView()
    private let scrollView = NSScrollView()
    private let textView = CardTextView()
    private let footerSep = DividerView()

    private let replaceBtn = PillButtonView()
    private let switchEngineBtn = PillButtonView()
    private let zoomOutBtn = PillButtonView()
    private let zoomResetBtn = PillButtonView()
    private let zoomInBtn = PillButtonView()
    private let copyBtn = PillButtonView()
    private let speakBtn = PillButtonView()
    private let errorActionBtn = PillButtonView()

    private var palette: ThemePalette
    private var languages: [LanguageOption] = []
    private var mode: String = "translate"
    private var targetCode: String = "zh-Hans"
    private var sourceText: String = ""
    private var latestTranslation: String = ""
    private var canReplace: Bool = false
    private var isScreenshot: Bool = false
    private var screenshotEngine: String = ""
    private var allowEngineSwitch: Bool = false
    private var fallbackEngine: String = ""
    private var isComplete: Bool = false
    private var statusIsError: Bool = false
    private var showingErrorText: Bool = false
    private var errorAction: String = "none"
    private var errorSettingsTab: String = "translation"
    private var lastErrorText: String = ""
    private var retryPending: Bool = false
    private var ttsActiveTarget: String = ""
    private var ttsLoading: Bool = false

    private var toolbarScale: Int = 100
    private var translationFontScale: Int = 100
    private var headerHeight: CGFloat = 38
    private var cardDragging = false
    private var cardUserMoved = false
    private var cardDragStartMouse: NSPoint = .zero
    private var cardDragStartOrigin: NSPoint = .zero

    private var copyResetTimer: Timer?
    private var speakHoverWatchTimer: Timer?
    private var outsideSpeakHoverSince: TimeInterval = 0
    private var ttsLoadingTimer: Timer?
    private var mdRenderTimer: Timer?
    private var retryWatchdogTimer: Timer?
    private var mdRenderPending = false
    private var hasRenderedStreamChunk = false
    private var lastMdRenderTime: TimeInterval = 0

    init(theme: String) {
        self.palette = ThemePalette.forTheme(theme)
        self.speakMenu = SpeakMenuPanel(theme: theme)
        self.langPicker = LangPickerPanel(theme: theme)
        super.init(contentRect: NSRect(x: 0, y: 0, width: 446, height: 250), cornerRadius: 12)

        sourceLabel.isBezeled = false
        sourceLabel.isEditable = false
        sourceLabel.isSelectable = false
        sourceLabel.drawsBackground = false
        sourceLabel.lineBreakMode = .byTruncatingTail
        sourceLabel.alignment = .left

        targetBtn.title = "简体中文 ▾"
        targetBtn.onClick = { [weak self] in self?.toggleLangPicker() }

        statusLabel.isBezeled = false
        statusLabel.isEditable = false
        statusLabel.isSelectable = false
        statusLabel.drawsBackground = false
        statusLabel.lineBreakMode = .byTruncatingTail
        statusLabel.alignment = .right

        closeBtn.title = "×"
        closeBtn.onClick = { [weak self] in
            guard let self = self else { return }
            let tok = self.activeTokenId
            self.clearVolatileSourceAndHide()
            self.onCloseRequested?(tok)
        }

        scrollView.hasVerticalScroller = true
        scrollView.hasHorizontalScroller = false
        scrollView.autohidesScrollers = true
        scrollView.borderType = .noBorder
        scrollView.drawsBackground = false

        textView.isEditable = false
        textView.isSelectable = true
        textView.isRichText = true
        textView.drawsBackground = false
        textView.textContainerInset = NSSize(width: 4, height: 4)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.textContainer?.widthTracksTextView = true
        scrollView.documentView = textView

        replaceBtn.title = "替换原文"
        replaceBtn.onClick = { [weak self] in
            guard let self = self, self.isComplete, self.replaceBtn.isEnabled, !self.latestTranslation.isEmpty else { return }
            self.replaceBtn.isEnabled = false
            self.onReplaceRequested?(self.activeTokenId, self.latestTranslation)
        }

        switchEngineBtn.title = "✦ 视觉重译"
        switchEngineBtn.isHidden = true
        switchEngineBtn.isEnabled = false
        switchEngineBtn.onClick = { [weak self] in
            guard let self = self, self.switchEngineBtn.isEnabled, !self.switchEngineBtn.isHidden, self.isScreenshot, self.allowEngineSwitch else { return }
            let nextEngine = (self.screenshotEngine == "local_ocr") ? "vision_llm" : "local_ocr"
            self.closeLangPicker()
            self.switchEngineBtn.isEnabled = false
            self.switchEngineBtn.resetHoverVisual()
            self.onSwitchEngineRequested?(self.activeTokenId, nextEngine)
        }

        zoomOutBtn.title = "A-"
        zoomOutBtn.onClick = { [weak self] in self?.stepFontScale(-10) }

        zoomResetBtn.title = "100%"
        zoomResetBtn.onClick = { [weak self] in self?.setFontScaleFromCard(100) }

        zoomInBtn.title = "A+"
        zoomInBtn.onClick = { [weak self] in self?.stepFontScale(10) }

        copyBtn.title = "复制"
        copyBtn.onClick = { [weak self] in self?.copyResult() }

        speakBtn.title = "🔊 朗读 ▴"
        speakBtn.isHidden = true
        speakBtn.onHoverEnter = { [weak self] in self?.openSpeakMenu() }
        speakBtn.onClick = { [weak self] in
            guard let self = self else { return }
            if !self.ttsActiveTarget.isEmpty {
                self.onStopSpeakRequested?()
            } else {
                self.openSpeakMenu()
            }
        }

        errorActionBtn.title = "↻ 重试"
        errorActionBtn.isHidden = true
        errorActionBtn.isEnabled = false
        errorActionBtn.onClick = { [weak self] in self?.handleErrorActionClick() }

        speakMenu.onPlaySourceClicked = { [weak self] in self?.handleMenuSpeakToggle(target: "source") }
        speakMenu.onPlayTranslationClicked = { [weak self] in self?.handleMenuSpeakToggle(target: "translation") }

        langPicker.onLanguageSelected = { [weak self] opt in
            guard let self = self else { return }
            self.closeLangPicker()
            self.targetCode = opt.code
            self.targetBtn.title = "\(opt.label) ▾"
            self.updateSwitchEngineButton(enabled: false)
            self.onRetranslateRequested?(self.activeTokenId, opt.code)
        }

        // Header dragging on background view top strip
        backgroundView.onMouseDown = { [weak self] event in
            guard let self = self else { return }
            let localPt = self.backgroundView.convert(event.locationInWindow, from: nil)
            guard localPt.y <= self.headerHeight else { return }
            self.cardDragging = true
            self.cardDragStartMouse = NSEvent.mouseLocation
            self.cardDragStartOrigin = self.frame.origin
            self.closeSpeakMenu()
            self.closeLangPicker()
        }
        backgroundView.onMouseDragged = { [weak self] _ in
            guard let self = self, self.cardDragging else { return }
            let cur = NSEvent.mouseLocation
            let dx = cur.x - self.cardDragStartMouse.x
            let dy = cur.y - self.cardDragStartMouse.y
            if abs(dx) >= 2 || abs(dy) >= 2 {
                self.cardUserMoved = true
            }
            let proposed = NSPoint(x: self.cardDragStartOrigin.x + dx, y: self.cardDragStartOrigin.y + dy)
            self.moveTopMostNoActivate(origin: Self.clampDraggedOrigin(proposed, size: self.frame.size, cursorAppKit: cur))
        }
        backgroundView.onMouseUp = { [weak self] _ in
            self?.cardDragging = false
        }

        for sub in [sourceLabel, targetBtn, statusLabel, closeBtn, headerSep, scrollView, footerSep,
                    replaceBtn, switchEngineBtn, zoomOutBtn, zoomResetBtn, zoomInBtn, copyBtn, speakBtn, errorActionBtn] as [NSView] {
            backgroundView.addSubview(sub)
        }

        applyScale(toolbarScale: 100, fontScale: 100)
        applyPalette(palette)
    }

    deinit {
        copyResetTimer?.invalidate()
        speakHoverWatchTimer?.invalidate()
        ttsLoadingTimer?.invalidate()
        mdRenderTimer?.invalidate()
        retryWatchdogTimer?.invalidate()
    }

    // MARK: Public API

    override func containsScreenPoint(_ appKitPoint: NSPoint) -> Bool {
        if super.containsScreenPoint(appKitPoint) {
            return true
        }
        if speakMenu.containsScreenPoint(appKitPoint) {
            return true
        }
        if langPicker.containsScreenPoint(appKitPoint) {
            return true
        }
        return false
    }

    func closeSpeakMenu() {
        speakHoverWatchTimer?.invalidate()
        speakHoverWatchTimer = nil
        outsideSpeakHoverSince = 0
        speakMenu.orderOut(nil)
    }

    func closeLangPicker() {
        langPicker.orderOut(nil)
    }

    func setLanguages(_ languages: [LanguageOption]) {
        self.languages = languages
        if langPicker.isVisible {
            langPicker.rebuild(languages: languages, selectedCode: targetCode, palette: palette, scale: toolbarScale)
        }
    }

    func applyScale(toolbarScale: Int, fontScale: Int, anchorPoint: NSPoint? = nil) {
        let nextToolbar = ScaleBounds.clampToolbar(toolbarScale)
        let nextFont = ScaleBounds.clampFont(fontScale)
        self.toolbarScale = nextToolbar
        self.translationFontScale = nextFont

        let uiRatio = CGFloat(nextToolbar) / 100.0
        let fontRatio = CGFloat(nextFont) / 100.0
        let heightBoost: CGFloat = fontRatio > 1.2 ? min(1.35, 1.0 + (fontRatio - 1.2) * 0.55) : 1.0

        let w = (446 * uiRatio).rounded()
        let h = (250 * uiRatio * heightBoost).rounded()
        let pad = max(6, (10 * uiRatio).rounded())
        let hdrH = (38 * uiRatio).rounded()
        let ftrH = (44 * uiRatio).rounded()
        headerHeight = hdrH

        let uiFont = NSFont.systemFont(ofSize: max(10.0, 12.0 * uiRatio), weight: .regular)
        let boldFont = NSFont.systemFont(ofSize: max(10.0, 12.0 * uiRatio), weight: .semibold)
        let langFont = NSFont.systemFont(ofSize: max(9.5, 11.0 * uiRatio), weight: .regular)

        setContentSize(NSSize(width: w, height: h))

        let effectiveSrcW = (mode == "optimize_prompt") ? (132 * uiRatio).rounded() : (isScreenshot ? (102 * uiRatio).rounded() : (88 * uiRatio).rounded())
        let tgtW = (96 * uiRatio).rounded()
        let closeW = (26 * uiRatio).rounded()
        let ctrlH = (26 * uiRatio).rounded()
        let hdrY = (hdrH - ctrlH) / 2

        sourceLabel.font = uiFont
        sourceLabel.frame = NSRect(x: pad, y: hdrY + 3, width: effectiveSrcW, height: ctrlH - 3)

        targetBtn.font = boldFont
        targetBtn.frame = NSRect(x: pad + effectiveSrcW + (2 * uiRatio).rounded(), y: hdrY, width: tgtW, height: ctrlH)

        let statusX = targetBtn.isHidden ? (targetBtn.frame.minX) : (targetBtn.frame.maxX + (6 * uiRatio).rounded())
        let closeX = w - pad - closeW
        statusLabel.font = uiFont
        statusLabel.frame = NSRect(x: statusX, y: hdrY + 3, width: max(30, closeX - statusX - (6 * uiRatio).rounded()), height: ctrlH - 3)

        closeBtn.font = boldFont
        closeBtn.frame = NSRect(x: closeX, y: hdrY, width: closeW, height: ctrlH)

        headerSep.frame = NSRect(x: 1, y: hdrH, width: w - 2, height: 1)

        scrollView.frame = NSRect(
            x: pad,
            y: hdrH + (8 * uiRatio).rounded(),
            width: w - pad * 2,
            height: max(60, h - hdrH - ftrH - (16 * uiRatio).rounded())
        )

        footerSep.frame = NSRect(x: 1, y: h - ftrH, width: w - 2, height: 1)

        replaceBtn.font = boldFont
        switchEngineBtn.font = uiFont
        speakBtn.font = uiFont
        errorActionBtn.font = boldFont
        copyBtn.font = uiFont
        zoomInBtn.font = boldFont
        zoomResetBtn.font = langFont
        zoomOutBtn.font = boldFont

        layoutFooterButtons()
        updateZoomButtons()
        speakMenu.applyScale(nextToolbar)
        if langPicker.isVisible {
            positionLangPicker()
        }

        if isVisible && activeTokenId == "preview" {
            latestTranslation = buildPreviewText()
            renderMarkdownToTextView(latestTranslation, scrollToEnd: false, resetToTop: false)
        } else if showingErrorText {
            renderErrorToTextView(lastErrorText, scrollToEnd: false)
        } else if !latestTranslation.isEmpty {
            renderMarkdownToTextView(latestTranslation, scrollToEnd: false, resetToTop: false)
        }

        if isVisible {
            let refPt = anchorPoint ?? frame.origin
            let clamped = ScreenCoords.clampOrigin(
                size: frame.size,
                preferred: frame.origin,
                screen: ScreenCoords.screen(containingAppKitPoint: refPt),
                margin: 8
            )
            setFrameOrigin(clamped)
        }
    }

    func applyPalette(_ palette: ThemePalette) {
        self.palette = palette
        updatePalette(palette, cornerRadius: 12)
        sourceLabel.textColor = palette.textMuted
        statusLabel.textColor = statusIsError ? palette.dangerBg : palette.textMuted
        targetBtn.styleColors(normalBg: palette.hoverBg, hoverBg: palette.border, fg: palette.textPrimary, isPrimary: false)
        closeBtn.styleColors(normalBg: .clear, hoverBg: palette.hoverBg, fg: palette.textMuted, isPrimary: false)
        headerSep.color = palette.divider
        footerSep.color = palette.divider
        replaceBtn.styleColors(normalBg: palette.accentBg, hoverBg: palette.accentHoverBg, fg: palette.accentText, isPrimary: true)
        switchEngineBtn.styleColors(normalBg: palette.hoverBg, hoverBg: palette.border, fg: palette.textPrimary, isPrimary: false)
        errorActionBtn.styleColors(normalBg: palette.accentBg, hoverBg: palette.accentHoverBg, fg: palette.accentText, isPrimary: true)
        zoomOutBtn.styleColors(normalBg: palette.surfaceAlt, hoverBg: palette.hoverBg, fg: palette.textPrimary, isPrimary: false)
        zoomResetBtn.styleColors(normalBg: .clear, hoverBg: palette.hoverBg, fg: palette.textMuted, isPrimary: false)
        zoomInBtn.styleColors(normalBg: palette.surfaceAlt, hoverBg: palette.hoverBg, fg: palette.textPrimary, isPrimary: false)
        copyBtn.styleColors(normalBg: palette.hoverBg, hoverBg: palette.border, fg: palette.textPrimary, isPrimary: false)
        speakMenu.applyPalette(palette)
        updateSpeakButton()
        if langPicker.isVisible {
            langPicker.rebuild(languages: languages, selectedCode: targetCode, palette: palette, scale: toolbarScale)
        }
        if showingErrorText {
            renderErrorToTextView(lastErrorText, scrollToEnd: false)
        } else if !latestTranslation.isEmpty {
            renderMarkdownToTextView(latestTranslation, scrollToEnd: false, resetToTop: false)
        }
    }

    func beginScreenshotPending(
        tokenId: String,
        anchorCgRect: CGRect,
        statusText: String,
        engine: String,
        allowEngineSwitch: Bool,
        preserveDraggedPos: Bool = false
    ) {
        closeSpeakMenu()
        closeLangPicker()
        cardDragging = false
        let keepPos = isVisible && cardUserMoved && (preserveDraggedPos || (!tokenId.isEmpty && activeTokenId == tokenId))
        if !keepPos { cardUserMoved = false }

        resetSessionState(tokenId: tokenId, mode: "translate", isScreenshot: true, engine: engine.isEmpty ? "local_ocr" : engine, allowSwitch: allowEngineSwitch, canReplace: false, sourceText: "")

        sourceLabel.stringValue = "🖼 截图翻译 →"
        targetBtn.isHidden = false
        targetBtn.isEnabled = false
        targetBtn.title = "识别中…"
        speakMenu.setResultNoun("译文")
        speakMenu.setSourceAvailable(false)

        statusIsError = false
        statusLabel.textColor = palette.textMuted
        statusLabel.stringValue = statusText.isEmpty ? "识别中…" : statusText
        textView.string = ""

        replaceBtn.isHidden = true
        replaceBtn.isEnabled = false
        switchEngineBtn.isHidden = true
        switchEngineBtn.isEnabled = false
        copyBtn.isHidden = false
        copyBtn.isEnabled = false
        speakBtn.isHidden = true
        speakBtn.isEnabled = false
        errorActionBtn.isHidden = true
        errorActionBtn.isEnabled = false

        showCard(anchorCgRect: anchorCgRect, keepDraggedPos: keepPos)
    }

    func beginTranslation(
        tokenId: String,
        anchorCgRect: CGRect,
        sourceLabel srcLabel: String,
        targetCode: String,
        targetLabel: String,
        canReplace: Bool,
        sourceText: String = "",
        mode: String = "translate",
        isScreenshot: Bool = false,
        screenshotEngine: String = "",
        allowEngineSwitch: Bool = false
    ) {
        closeSpeakMenu()
        closeLangPicker()
        cardDragging = false
        let keepPos = isVisible && cardUserMoved && !tokenId.isEmpty && activeTokenId == tokenId
        if !keepPos { cardUserMoved = false }

        let normMode = mode.isEmpty ? "translate" : mode
        self.targetCode = targetCode.isEmpty ? "zh-Hans" : targetCode
        resetSessionState(tokenId: tokenId, mode: normMode, isScreenshot: isScreenshot, engine: screenshotEngine, allowSwitch: allowEngineSwitch, canReplace: canReplace, sourceText: sourceText)

        let isPromptOpt = !isScreenshot && normMode == "optimize_prompt"
        let isSummary = !isScreenshot && normMode == "summary"
        let isExplain = !isScreenshot && normMode == "explain"

        targetBtn.isHidden = isPromptOpt
        targetBtn.isEnabled = !isPromptOpt

        if isScreenshot {
            sourceLabel.stringValue = "🖼 截图翻译 →"
            targetBtn.title = "\(targetLabel.isEmpty ? self.targetCode : targetLabel) ▾"
            replaceBtn.title = "替换原文"
            speakMenu.setResultNoun("译文")
            speakMenu.setSourceAvailable(!sourceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        } else if isPromptOpt {
            sourceLabel.stringValue = "✦ 提示词优化"
            replaceBtn.title = "替换提示词"
            speakMenu.setResultNoun("结果")
            speakMenu.setSourceAvailable(true)
        } else if isExplain {
            sourceLabel.stringValue = "？ 解释 →"
            targetBtn.title = "\(targetLabel.isEmpty ? self.targetCode : targetLabel) ▾"
            replaceBtn.title = "替换原文"
            speakMenu.setResultNoun("解释")
            speakMenu.setSourceAvailable(true)
        } else {
            sourceLabel.stringValue = isSummary ? "≡ 总结 →" : "\(srcLabel.isEmpty ? "自动检测" : srcLabel) →"
            targetBtn.title = "\(targetLabel.isEmpty ? self.targetCode : targetLabel) ▾"
            replaceBtn.title = "替换原文"
            speakMenu.setResultNoun(isSummary ? "总结" : "译文")
            speakMenu.setSourceAvailable(true)
        }

        statusIsError = false
        statusLabel.textColor = palette.textMuted
        statusLabel.stringValue = runningStatusText()
        textView.string = ""

        replaceBtn.isHidden = !canReplace
        replaceBtn.isEnabled = false
        updateSwitchEngineButton(enabled: false)
        copyBtn.isHidden = false
        copyBtn.isEnabled = false
        speakBtn.isHidden = true
        speakBtn.isEnabled = false
        errorActionBtn.isHidden = true
        errorActionBtn.isEnabled = false

        showCard(anchorCgRect: anchorCgRect, keepDraggedPos: keepPos)
    }

    func showPreview(anchorCgRect: CGRect) {
        beginTranslation(
            tokenId: "preview",
            anchorCgRect: anchorCgRect,
            sourceLabel: "预览",
            targetCode: "zh-Hans",
            targetLabel: "简体中文",
            canReplace: true,
            sourceText: "Sample source text for voice preview.",
            mode: "translate"
        )
        targetBtn.isEnabled = false
        completeTranslation(tokenId: "preview", fullText: buildPreviewText(), truncated: false)
        replaceBtn.isEnabled = false
    }

    func appendDelta(tokenId: String, delta: String) {
        guard tokenId == activeTokenId, !delta.isEmpty else { return }
        showingErrorText = false
        latestTranslation += delta
        statusIsError = false
        statusLabel.textColor = palette.textMuted
        statusLabel.stringValue = runningStatusText()
        if !copyBtn.isEnabled && !latestTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            copyBtn.isEnabled = true
        }

        let now = ProcessInfo.processInfo.systemUptime
        if !hasRenderedStreamChunk || (now - lastMdRenderTime) >= 0.09 {
            mdRenderTimer?.invalidate()
            mdRenderPending = false
            hasRenderedStreamChunk = true
            lastMdRenderTime = now
            renderMarkdownToTextView(latestTranslation, scrollToEnd: true, resetToTop: false)
        } else if !mdRenderPending {
            mdRenderPending = true
            mdRenderTimer?.invalidate()
            mdRenderTimer = Timer.scheduledTimer(withTimeInterval: 0.09, repeats: false) { [weak self] _ in
                guard let self = self, self.mdRenderPending, !self.isComplete, !self.showingErrorText else { return }
                self.mdRenderPending = false
                self.hasRenderedStreamChunk = true
                self.lastMdRenderTime = ProcessInfo.processInfo.systemUptime
                self.renderMarkdownToTextView(self.latestTranslation, scrollToEnd: true, resetToTop: false)
            }
        }
    }

    func setStatus(tokenId: String, status: String) {
        guard tokenId == activeTokenId else { return }
        statusIsError = false
        statusLabel.textColor = palette.textMuted
        statusLabel.stringValue = status
    }

    func completeTranslation(tokenId: String, fullText: String, truncated: Bool) {
        guard tokenId == activeTokenId else { return }
        retryWatchdogTimer?.invalidate()
        retryPending = false
        errorAction = "none"
        lastErrorText = ""
        errorActionBtn.isHidden = true
        errorActionBtn.isEnabled = false
        mdRenderTimer?.invalidate()
        mdRenderPending = false
        hasRenderedStreamChunk = true
        lastMdRenderTime = ProcessInfo.processInfo.systemUptime
        showingErrorText = false
        if !fullText.isEmpty || latestTranslation.isEmpty {
            latestTranslation = fullText
        }
        isComplete = true

        renderMarkdownToTextView(latestTranslation, scrollToEnd: false, resetToTop: true)
        statusIsError = truncated
        statusLabel.textColor = truncated ? palette.dangerBg : palette.textMuted
        statusLabel.stringValue = truncated ? truncatedStatusText() : "完成"

        let hasResult = !latestTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        replaceBtn.isHidden = !canReplace
        replaceBtn.isEnabled = canReplace && !truncated && hasResult
        updateSwitchEngineButton(enabled: true)
        copyBtn.isHidden = false
        copyBtn.isEnabled = hasResult
        speakBtn.isHidden = !hasResult
        speakBtn.isEnabled = hasResult
        layoutFooterButtons()
        updateSpeakButton()
    }

    func showError(
        tokenId: String,
        error: String,
        disableTargetPicker: Bool = false,
        errorAction: String = "none",
        fallbackEngine: String = "",
        settingsTab: String = "translation"
    ) {
        guard tokenId.isEmpty || tokenId == activeTokenId else { return }
        retryWatchdogTimer?.invalidate()
        retryPending = false
        closeSpeakMenu()
        closeLangPicker()
        mdRenderTimer?.invalidate()
        mdRenderPending = false
        isComplete = false
        showingErrorText = true
        if disableTargetPicker { targetBtn.isEnabled = false }

        self.fallbackEngine = fallbackEngine
        self.errorSettingsTab = settingsTab.isEmpty ? "translation" : settingsTab
        if errorAction == "retry" || errorAction == "open_settings" || errorAction == "request_ax" {
            self.errorAction = errorAction
        } else if errorAction == "switch_engine" && !fallbackEngine.isEmpty {
            self.errorAction = "switch_engine"
        } else {
            self.errorAction = "none"
        }
        self.lastErrorText = error

        let hasPartial = !latestTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        statusIsError = true
        statusLabel.textColor = palette.dangerBg
        statusLabel.stringValue = hasPartial ? "已中断" : "失败"
        renderErrorToTextView(error, scrollToEnd: true)

        replaceBtn.isEnabled = false
        copyBtn.isHidden = false
        copyBtn.isEnabled = hasPartial
        speakBtn.isHidden = true
        speakBtn.isEnabled = false

        switch self.errorAction {
        case "retry":
            errorActionBtn.title = "↻ 重试"
            errorActionBtn.isHidden = false
            errorActionBtn.isEnabled = true
        case "open_settings":
            errorActionBtn.title = "⚙ 设置"
            errorActionBtn.isHidden = false
            errorActionBtn.isEnabled = true
        case "request_ax":
            errorActionBtn.title = "🔓 授权辅助功能"
            errorActionBtn.isHidden = false
            errorActionBtn.isEnabled = true
        case "switch_engine":
            errorActionBtn.title = (fallbackEngine == "local_ocr") ? "⚡ 用本地 OCR" : "✦ 视觉重试"
            errorActionBtn.isHidden = false
            errorActionBtn.isEnabled = true
        default:
            errorActionBtn.isHidden = true
            errorActionBtn.isEnabled = false
        }
        errorActionBtn.resetHoverVisual()

        if isScreenshot && allowEngineSwitch && self.errorAction != "switch_engine" {
            updateSwitchEngineButton(enabled: true)
        } else {
            switchEngineBtn.isHidden = true
            switchEngineBtn.isEnabled = false
        }
        layoutFooterButtons()
    }

    func markAccessibilityGrantedIfShowingPrompt() {
        guard isVisible, showingErrorText, errorAction == "request_ax" else { return }
        statusIsError = false
        statusLabel.textColor = palette.isDark
            ? NSColor(srgbRed: 0.36, green: 0.85, blue: 0.50, alpha: 1.0)
            : NSColor(srgbRed: 0.11, green: 0.58, blue: 0.28, alpha: 1.0)
        statusLabel.stringValue = "✅ 辅助功能已授权，请重新划选"
        errorActionBtn.isHidden = true
        errorActionBtn.isEnabled = false
        layoutFooterButtons()
    }

    func showReplaceError(_ reason: String) {
        let isExpired = (reason == "token-expired")
        statusIsError = true
        statusLabel.textColor = palette.dangerBg
        statusLabel.stringValue = isExpired
            ? "替换失败: 选区已超过120秒有效期，请复制译文"
            : "替换失败: \(reason.isEmpty ? "窗口焦点已变化" : reason)"
        replaceBtn.isEnabled = !isExpired && canReplace && isComplete && !latestTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    func clearVolatileSourceAndHide() {
        retryWatchdogTimer?.invalidate()
        retryPending = false
        errorAction = "none"
        errorSettingsTab = "translation"
        fallbackEngine = ""
        isScreenshot = false
        screenshotEngine = ""
        allowEngineSwitch = false
        lastErrorText = ""
        errorActionBtn.isHidden = true
        errorActionBtn.isEnabled = false
        switchEngineBtn.isHidden = true
        switchEngineBtn.isEnabled = false
        copyBtn.isHidden = false
        speakMenu.setSourceAvailable(true)
        closeSpeakMenu()
        closeLangPicker()
        mdRenderTimer?.invalidate()
        mdRenderPending = false
        showingErrorText = false
        cardDragging = false
        cardUserMoved = false
        sourceText = ""
        latestTranslation = ""
        ttsActiveTarget = ""
        ttsLoading = false
        ttsLoadingTimer?.invalidate()
        copyResetTimer?.invalidate()
        copyBtn.title = "复制"
        orderOut(nil)
    }

    func setTtsState(state: String, target: String, errorMessage: String) {
        let lowerState = state.lowercased()
        let isCardTarget = (target == "source" || target == "translation")

        if lowerState == "speaking" && isCardTarget {
            ttsLoading = false
            ttsLoadingTimer?.invalidate()
            ttsActiveTarget = target
            updateSpeakButton()
            return
        }
        if lowerState == "error" {
            ttsLoading = false
            ttsLoadingTimer?.invalidate()
            ttsActiveTarget = ""
            if isVisible && isCardTarget {
                statusIsError = true
                statusLabel.textColor = palette.dangerBg
                statusLabel.stringValue = "朗读失败: \(errorMessage.isEmpty ? "设备不可用" : errorMessage)"
            }
            updateSpeakButton()
            return
        }
        if !isCardTarget || ttsActiveTarget == target || target.isEmpty {
            ttsLoading = false
            ttsLoadingTimer?.invalidate()
            ttsActiveTarget = ""
            updateSpeakButton()
        }
    }

    // MARK: Internal Helpers

    private func resetSessionState(tokenId: String, mode: String, isScreenshot: Bool, engine: String, allowSwitch: Bool, canReplace: Bool, sourceText: String) {
        activeTokenId = tokenId
        self.mode = mode
        self.isScreenshot = isScreenshot
        self.screenshotEngine = engine
        self.allowEngineSwitch = allowSwitch
        self.fallbackEngine = ""
        self.canReplace = canReplace
        self.sourceText = sourceText
        self.latestTranslation = ""
        self.isComplete = false
        self.showingErrorText = false
        self.retryWatchdogTimer?.invalidate()
        self.retryPending = false
        self.errorAction = "none"
        self.lastErrorText = ""
        self.mdRenderTimer?.invalidate()
        self.mdRenderPending = false
        self.hasRenderedStreamChunk = false
        self.lastMdRenderTime = 0
        self.ttsActiveTarget = ""
        self.ttsLoading = false
        self.ttsLoadingTimer?.invalidate()
    }

    private func showCard(anchorCgRect: CGRect, keepDraggedPos: Bool) {
        let refAppKit = keepDraggedPos
            ? NSPoint(x: frame.midX, y: frame.midY)
            : ScreenCoords.cgToAppKit(point: CGPoint(x: anchorCgRect.midX, y: anchorCgRect.midY))
        applyScale(toolbarScale: toolbarScale, fontScale: translationFontScale, anchorPoint: refAppKit)
        layoutFooterButtons()
        let origin: NSPoint
        if keepDraggedPos {
            origin = ScreenCoords.clampOrigin(
                size: frame.size,
                preferred: frame.origin,
                screen: ScreenCoords.screen(containingAppKitPoint: refAppKit),
                margin: 8
            )
        } else {
            origin = ScreenCoords.placeNearAnchor(size: frame.size, anchorCgRect: anchorCgRect, preferAbove: false, gap: 10, margin: 8)
        }
        showTopMostNoActivate(origin: origin)
    }

    private func layoutFooterButtons() {
        let s = CGFloat(toolbarScale) / 100.0
        let w = frame.width
        let h = frame.height
        let pad = max(6, (10 * s).rounded())
        let ftrH = (44 * s).rounded()
        let btnH = (28 * s).rounded()
        let btnY = h - ftrH + (ftrH - btnH) / 2
        let gap = max(3, (6 * s).rounded())
        let tinyGap = max(2, (2 * s).rounded())

        let replaceW = (90 * s).rounded()
        let copyW = (54 * s).rounded()
        let speakW = (76 * s).rounded()
        let wideErrW = (errorAction == "request_ax" ? 116 * s : 94 * s).rounded()
        let zoomBtnW = (28 * s).rounded()
        let zoomPctW = (42 * s).rounded()

        replaceBtn.frame = NSRect(x: pad, y: btnY, width: replaceW, height: btnH)
        switchEngineBtn.frame = replaceBtn.frame

        let wideErr = !errorActionBtn.isHidden && (errorAction == "switch_engine" || errorAction == "request_ax")
        let rightSlotW = wideErr ? wideErrW : speakW
        let speakX = w - pad - speakW
        let errX = w - pad - rightSlotW
        let copyX = errX - gap - copyW
        let zoomInX = copyX - (10 * s).rounded() - zoomBtnW
        let zoomResetX = zoomInX - tinyGap - zoomPctW
        let zoomOutX = zoomResetX - tinyGap - zoomBtnW

        speakBtn.frame = NSRect(x: speakX, y: btnY, width: speakW, height: btnH)
        errorActionBtn.frame = NSRect(x: errX, y: btnY, width: rightSlotW, height: btnH)
        copyBtn.frame = NSRect(x: copyX, y: btnY, width: copyW, height: btnH)
        zoomInBtn.frame = NSRect(x: zoomInX, y: btnY, width: zoomBtnW, height: btnH)
        zoomResetBtn.frame = NSRect(x: zoomResetX, y: btnY, width: zoomPctW, height: btnH)
        zoomOutBtn.frame = NSRect(x: zoomOutX, y: btnY, width: zoomBtnW, height: btnH)
    }

    private func updateSwitchEngineButton(enabled: Bool) {
        let show = isScreenshot && !canReplace && allowEngineSwitch
        switchEngineBtn.title = (screenshotEngine == "local_ocr") ? "✦ 视觉重译" : "⚡ 本地 OCR"
        switchEngineBtn.isHidden = !show
        switchEngineBtn.isEnabled = show && enabled
        if !show || !enabled {
            switchEngineBtn.resetHoverVisual()
        }
    }

    private func stepFontScale(_ delta: Int) {
        setFontScaleFromCard(translationFontScale + delta)
    }

    private func setFontScaleFromCard(_ next: Int) {
        let clamped = ScaleBounds.clampFont(next)
        guard clamped != translationFontScale else { return }
        applyScale(toolbarScale: toolbarScale, fontScale: clamped)
        onFontScaleChanged?(clamped)
    }

    private func updateZoomButtons() {
        zoomOutBtn.isEnabled = translationFontScale > ScaleBounds.minFont
        zoomInBtn.isEnabled = translationFontScale < ScaleBounds.maxFont
        zoomResetBtn.title = "\(translationFontScale)%"
    }

    private func runningStatusText() -> String {
        switch mode {
        case "explain": return "解释中…"
        case "summary": return "总结中…"
        case "optimize_prompt": return "优化中…"
        default: return "翻译中…"
        }
    }

    private func truncatedStatusText() -> String {
        switch mode {
        case "explain": return "解释被截断"
        case "summary": return "摘要被截断"
        case "optimize_prompt": return "结果被截断"
        default: return "译文被截断"
        }
    }

    private func buildPreviewText() -> String {
        return "**皮肤与富文本卡片预览**（字号 `\(translationFontScale)%`，工具栏 `\(toolbarScale)%`）\n" +
               "- **悬停副功能**：将鼠标移至上方工具栏带标记按钮可预览 **90%** 悬停副动作\n" +
               "- **实时生效**：点击下方 `A-` / `100%` / `A+` 或切换节气 / 节日皮肤立即更新\n" +
               "  - 点击右上角 `×` 或按 `Esc` 关闭预览"
    }

    private func handleErrorActionClick() {
        guard errorActionBtn.isEnabled, !errorActionBtn.isHidden else { return }
        closeLangPicker()
        switch errorAction {
        case "open_settings":
            retryWatchdogTimer?.invalidate()
            retryPending = false
            let tab = errorSettingsTab.isEmpty ? "translation" : errorSettingsTab
            clearVolatileSourceAndHide()
            onOpenSettingsRequested?(tab)
        case "request_ax":
            onRequestAccessibility?()
        case "retry":
            guard !retryPending else { return }
            let tok = activeTokenId
            retryPending = true
            errorActionBtn.isEnabled = false
            errorActionBtn.isHidden = true
            updateSwitchEngineButton(enabled: false)
            statusIsError = false
            statusLabel.textColor = palette.textMuted
            statusLabel.stringValue = "重试中…"
            retryWatchdogTimer?.invalidate()
            retryWatchdogTimer = Timer.scheduledTimer(withTimeInterval: 3.0, repeats: false) { [weak self] _ in
                guard let self = self, self.retryPending, self.isVisible, self.showingErrorText, self.errorAction == "retry" else { return }
                self.retryPending = false
                self.statusIsError = true
                self.statusLabel.textColor = self.palette.dangerBg
                self.statusLabel.stringValue = "重试无响应"
                self.errorActionBtn.isHidden = false
                self.errorActionBtn.isEnabled = true
                self.updateSwitchEngineButton(enabled: self.allowEngineSwitch)
            }
            onRetryRequested?(tok)
        case "switch_engine":
            let tok = activeTokenId
            let next = fallbackEngine
            guard !next.isEmpty else { return }
            retryWatchdogTimer?.invalidate()
            retryPending = false
            errorActionBtn.isEnabled = false
            errorActionBtn.isHidden = true
            updateSwitchEngineButton(enabled: false)
            statusIsError = false
            statusLabel.textColor = palette.textMuted
            statusLabel.stringValue = "切换引擎重试…"
            layoutFooterButtons()
            onSwitchEngineRequested?(tok, next)
        default:
            break
        }
    }

    private func handleMenuSpeakToggle(target: String) {
        if ttsActiveTarget == target {
            onStopSpeakRequested?()
            return
        }
        let isSource = (target == "source")
        let text = isSource ? sourceText : HelperUtils.stripMarkdownForSpeech(latestTranslation)
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        ttsActiveTarget = target
        ttsLoading = true
        ttsLoadingTimer?.invalidate()
        ttsLoadingTimer = Timer.scheduledTimer(withTimeInterval: 0.15, repeats: false) { [weak self] _ in
            guard let self = self, self.ttsLoading, !self.ttsActiveTarget.isEmpty else { return }
            self.updateSpeakButton()
        }
        updateSpeakButton()
        if isSource {
            onSpeakSourceRequested?(text)
        } else {
            onSpeakTranslationRequested?(text)
        }
    }

    private func openSpeakMenu() {
        guard isComplete, !speakBtn.isHidden, isVisible else { return }
        outsideSpeakHoverSince = 0
        speakMenu.setPlaybackState(
            activeTarget: ttsActiveTarget,
            loading: ttsLoading,
            hasSource: !sourceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            hasTranslation: !latestTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        )
        speakMenu.applyScale(toolbarScale)

        let btnScreen = convertToScreen(speakBtn.convert(speakBtn.bounds, to: nil))
        let screen = ScreenCoords.screen(containingAppKitPoint: NSPoint(x: btnScreen.midX, y: btnScreen.midY))
        let vis = screen.visibleFrame
        let gap: CGFloat = 4
        var x = btnScreen.maxX - speakMenu.frame.width
        x = max(vis.minX + 6, min(vis.maxX - speakMenu.frame.width - 6, x))
        let yAbove = btnScreen.maxY + gap
        let yBelow = btnScreen.minY - speakMenu.frame.height - gap
        let y = (yAbove + speakMenu.frame.height <= vis.maxY - 6) ? yAbove : max(vis.minY + 6, yBelow)
        speakMenu.showTopMostNoActivate(origin: NSPoint(x: x, y: y))

        if speakHoverWatchTimer == nil {
            speakHoverWatchTimer = Timer.scheduledTimer(withTimeInterval: 0.04, repeats: true) { [weak self] _ in
                self?.onSpeakHoverWatchTick()
            }
        }
    }

    private func onSpeakHoverWatchTick() {
        guard isVisible, !speakBtn.isHidden, speakMenu.isVisible else {
            closeSpeakMenu()
            return
        }
        let mouse = NSEvent.mouseLocation
        let btnRect = convertToScreen(speakBtn.convert(speakBtn.bounds, to: nil)).insetBy(dx: -2, dy: -2)
        let menuRect = speakMenu.frame.insetBy(dx: -2, dy: -2)
        let minX = min(btnRect.minX, menuRect.minX)
        let maxX = max(btnRect.maxX, menuRect.maxX)
        let minY = min(btnRect.maxY, menuRect.maxY)
        let maxY = max(btnRect.minY, menuRect.minY)
        let corridor = NSRect(x: minX, y: min(minY, maxY), width: maxX - minX, height: abs(maxY - minY))
        if btnRect.contains(mouse) || menuRect.contains(mouse) || corridor.contains(mouse) {
            outsideSpeakHoverSince = 0
            return
        }
        let now = ProcessInfo.processInfo.systemUptime
        if outsideSpeakHoverSince == 0 {
            outsideSpeakHoverSince = now
            return
        }
        if now - outsideSpeakHoverSince >= 0.12 {
            closeSpeakMenu()
        }
    }

    private func updateSpeakButton() {
        if !ttsActiveTarget.isEmpty {
            if ttsLoading {
                speakBtn.title = "⏳ 准备中"
                speakBtn.styleColors(normalBg: palette.accentBg, hoverBg: palette.accentHoverBg, fg: palette.accentText, isPrimary: true)
            } else {
                speakBtn.title = "■ 停止"
                speakBtn.styleColors(normalBg: palette.dangerBg, hoverBg: palette.dangerBg, fg: palette.dangerText, isPrimary: true)
            }
        } else {
            speakBtn.title = "🔊 朗读 ▴"
            speakBtn.styleColors(normalBg: palette.hoverBg, hoverBg: palette.border, fg: palette.textPrimary, isPrimary: false)
        }
        speakMenu.setPlaybackState(
            activeTarget: ttsActiveTarget,
            loading: ttsLoading,
            hasSource: !sourceText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            hasTranslation: !latestTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        )
    }

    private func copyResult() {
        guard !latestTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        if MacClipboard.setPlainText(latestTranslation) {
            copyBtn.title = "已复制 ✓"
            copyResetTimer?.invalidate()
            copyResetTimer = Timer.scheduledTimer(withTimeInterval: 1.4, repeats: false) { [weak self] _ in
                self?.copyBtn.title = "复制"
            }
        }
    }

    private func toggleLangPicker() {
        guard targetBtn.isEnabled else { return }
        if langPicker.isVisible {
            closeLangPicker()
        } else {
            positionLangPicker()
            langPicker.orderFrontRegardless()
        }
    }

    private func positionLangPicker() {
        langPicker.rebuild(languages: languages, selectedCode: targetCode, palette: palette, scale: toolbarScale)
        let btnScreen = convertToScreen(targetBtn.convert(targetBtn.bounds, to: nil))
        let screen = ScreenCoords.screen(containingAppKitPoint: NSPoint(x: btnScreen.midX, y: btnScreen.midY))
        let vis = screen.visibleFrame
        let x = max(vis.minX + 6, min(vis.maxX - langPicker.frame.width - 6, btnScreen.minX))
        let yBelow = btnScreen.minY - langPicker.frame.height - 4
        let y = (yBelow >= vis.minY + 6) ? yBelow : min(vis.maxY - langPicker.frame.height - 6, btnScreen.maxY + 4)
        langPicker.setFrameOrigin(NSPoint(x: x, y: y))
    }

    // MARK: Rich Attributed Markdown + Dictionary Card Rendering

    private func resolveCodeColor() -> NSColor {
        let base = palette.isDark ? palette.accentTop : palette.accentBg
        if palette.isDark && base.perceivedBrightness < 0.55 {
            return base.blended(with: .white, fraction: 0.35)
        }
        if !palette.isDark && base.perceivedBrightness > 0.58 {
            return base.blended(with: .black, fraction: 0.25)
        }
        return base
    }

    private func renderMarkdownToTextView(_ markdown: String, scrollToEnd: Bool, resetToTop: Bool) {
        let savedRange = scrollView.contentView.bounds.origin
        let savedSelection = textView.selectedRange()
        let attr = buildRichAttributedText(markdown, dimmedPartial: false, interruptedReason: nil)
        textView.textStorage?.setAttributedString(attr)

        if scrollToEnd {
            let len = textView.string.utf16.count
            textView.scrollRangeToVisible(NSRange(location: len, length: 0))
        } else if resetToTop {
            textView.scrollRangeToVisible(NSRange(location: 0, length: 0))
            scrollView.contentView.scroll(to: .zero)
            scrollView.reflectScrolledClipView(scrollView.contentView)
        } else {
            let maxLen = textView.string.utf16.count
            let start = min(savedSelection.location, maxLen)
            let len = min(savedSelection.length, maxLen - start)
            textView.setSelectedRange(NSRange(location: start, length: len))
            scrollView.contentView.scroll(to: savedRange)
            scrollView.reflectScrolledClipView(scrollView.contentView)
        }
    }

    private func renderErrorToTextView(_ error: String, scrollToEnd: Bool) {
        let hasPartial = !latestTranslation.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        if hasPartial {
            let attr = buildRichAttributedText(latestTranslation, dimmedPartial: true, interruptedReason: error.isEmpty ? "请求失败" : error)
            textView.textStorage?.setAttributedString(attr)
            if scrollToEnd {
                textView.scrollRangeToVisible(NSRange(location: textView.string.utf16.count, length: 0))
            }
        } else {
            let fontRatio = CGFloat(translationFontScale) / 100.0
            let bodyFont = NSFont.systemFont(ofSize: max(10.5, 13.0 * fontRatio), weight: .regular)
            let para = NSMutableParagraphStyle()
            para.lineSpacing = 3
            let msg = error.isEmpty ? "翻译失败" : error
            let attr = NSAttributedString(string: msg, attributes: [
                .font: bodyFont,
                .foregroundColor: palette.textPrimary,
                .paragraphStyle: para,
            ])
            textView.textStorage?.setAttributedString(attr)
            textView.scrollRangeToVisible(NSRange(location: 0, length: 0))
        }
    }

    private func buildRichAttributedText(_ markdown: String, dimmedPartial: Bool, interruptedReason: String?) -> NSAttributedString {
        let fontRatio = CGFloat(translationFontScale) / 100.0
        let bodyPt = max(10.5, 13.0 * fontRatio)
        let bodyFont = NSFont.systemFont(ofSize: bodyPt, weight: .regular)
        let boldFont = NSFont.systemFont(ofSize: bodyPt, weight: .semibold)
        let headingFont = NSFont.systemFont(ofSize: bodyPt + 1.0, weight: .bold)
        let codeFont = NSFont.monospacedSystemFont(ofSize: max(9.5, bodyPt - 0.5), weight: .regular)

        let baseColor = dimmedPartial ? palette.textMuted : palette.textPrimary
        let codeColor = dimmedPartial ? palette.textMuted : resolveCodeColor()
        let bulletColor = palette.textMuted
        let accentColor = palette.isDark ? palette.accentTop : palette.accentBg

        let out = NSMutableAttributedString()
        let normalized = markdown.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.components(separatedBy: "\n")

        let looksLikeDictCard = detectDictionaryCard(lines: lines)

        for (idx, rawLine) in lines.enumerated() {
            if idx > 0 {
                out.append(NSAttributedString(string: "\n", attributes: [.font: bodyFont, .foregroundColor: baseColor]))
            }

            var indentCols = 0
            var wsEnd = rawLine.startIndex
            while wsEnd < rawLine.endIndex && (rawLine[wsEnd] == " " || rawLine[wsEnd] == "\t") {
                indentCols += (rawLine[wsEnd] == "\t") ? 2 : 1
                wsEnd = rawLine.index(after: wsEnd)
            }
            let trimmedStart = String(rawLine[wsEnd...])
            let isEmpty = trimmedStart.trimmingCharacters(in: .whitespaces).isEmpty
            if isEmpty {
                continue
            }

            let para = NSMutableParagraphStyle()
            para.lineSpacing = 3.0
            para.paragraphSpacing = 2.0

            // Heading (# .. ######)
            var hashCount = 0
            var hIdx = trimmedStart.startIndex
            while hIdx < trimmedStart.endIndex && hashCount < 6 && trimmedStart[hIdx] == "#" {
                hashCount += 1
                hIdx = trimmedStart.index(after: hIdx)
            }
            if hashCount > 0 && hIdx < trimmedStart.endIndex && trimmedStart[hIdx] == " " {
                let headingText = String(trimmedStart[trimmedStart.index(after: hIdx)...]).trimmingCharacters(in: .whitespaces)
                para.paragraphSpacingBefore = idx == 0 ? 0 : 5
                para.paragraphSpacing = 2.5
                appendInlineMarkdown(headingText, to: out, regularFont: headingFont, boldFont: headingFont, codeFont: codeFont, baseColor: looksLikeDictCard ? accentColor : baseColor, codeColor: codeColor, paragraphStyle: para)
                continue
            }

            // Bullet (- / *)
            if trimmedStart.hasPrefix("- ") || trimmedStart.hasPrefix("* ") {
                let isSub = indentCols >= 2
                let indent: CGFloat = (isSub ? 24 : 12) * fontRatio
                let hang: CGFloat = 12 * fontRatio
                para.headIndent = indent + hang
                para.firstLineHeadIndent = indent
                out.append(NSAttributedString(string: isSub ? "◦ " : "• ", attributes: [
                    .font: bodyFont,
                    .foregroundColor: bulletColor,
                    .paragraphStyle: para,
                ]))
                let body = String(trimmedStart.dropFirst(2))
                appendInlineMarkdown(body, to: out, regularFont: bodyFont, boldFont: boldFont, codeFont: codeFont, baseColor: baseColor, codeColor: codeColor, paragraphStyle: para)
                continue
            }

            // Doubao-style dictionary line styling (phonetics / POS badges / section titles)
            if looksLikeDictCard {
                if let posMatch = matchDictionaryPosPrefix(trimmedStart) {
                    para.paragraphSpacing = 3.0
                    out.append(NSAttributedString(string: posMatch.prefix, attributes: [
                        .font: boldFont,
                        .foregroundColor: accentColor,
                        .backgroundColor: accentColor.withAlphaComponent(palette.isDark ? 0.16 : 0.10),
                        .paragraphStyle: para,
                    ]))
                    appendInlineMarkdown(posMatch.rest, to: out, regularFont: bodyFont, boldFont: boldFont, codeFont: codeFont, baseColor: baseColor, codeColor: codeColor, paragraphStyle: para)
                    continue
                }
                if isPhoneticLine(trimmedStart) {
                    let phonFont = NSFont.systemFont(ofSize: max(9.5, bodyPt - 0.5), weight: .regular)
                    appendInlineMarkdown(trimmedStart, to: out, regularFont: phonFont, boldFont: boldFont, codeFont: codeFont, baseColor: palette.textMuted, codeColor: accentColor, paragraphStyle: para)
                    continue
                }
            }

            appendInlineMarkdown(rawLine, to: out, regularFont: bodyFont, boldFont: boldFont, codeFont: codeFont, baseColor: baseColor, codeColor: codeColor, paragraphStyle: para)
        }

        if let reason = interruptedReason {
            let para = NSMutableParagraphStyle()
            para.paragraphSpacingBefore = 6
            para.lineSpacing = 3
            if out.length > 0 {
                out.append(NSAttributedString(string: "\n\n", attributes: [.font: bodyFont]))
            }
            out.append(NSAttributedString(string: "⚠ 已中断：", attributes: [
                .font: boldFont,
                .foregroundColor: palette.dangerBg,
                .paragraphStyle: para,
            ]))
            let cleanReason = reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "请求失败" : reason
            out.append(NSAttributedString(string: cleanReason, attributes: [
                .font: bodyFont,
                .foregroundColor: palette.dangerBg,
                .paragraphStyle: para,
            ]))
        }

        return out
    }

    private func detectDictionaryCard(lines: [String]) -> Bool {
        var score = 0
        for line in lines.prefix(12) {
            let t = line.trimmingCharacters(in: .whitespaces)
            if isPhoneticLine(t) { score += 1 }
            if matchDictionaryPosPrefix(t) != nil { score += 1 }
            if t.contains("释义") || t.contains("例句") || t.contains("词形") || t.contains("近义词") || t.contains("反义词") || t.contains("常见搭配") {
                score += 1
            }
        }
        return score >= 2
    }

    private func isPhoneticLine(_ line: String) -> Bool {
        if line.contains("英 /") || line.contains("美 /") || line.contains("英[") || line.contains("美[") || line.contains("音标") {
            return true
        }
        if line.hasPrefix("/") && line.hasSuffix("/") && line.count >= 3 && line.count <= 48 {
            return true
        }
        return false
    }

    private func matchDictionaryPosPrefix(_ line: String) -> (prefix: String, rest: String)? {
        let tags = ["adj.", "adv.", "prep.", "conj.", "pron.", "int.", "num.", "art.", "aux.", "vt.", "vi.", "n.", "v."]
        for tag in tags {
            if line.hasPrefix(tag + " ") {
                let rest = String(line.dropFirst(tag.count))
                return (tag, rest)
            }
        }
        return nil
    }

    private func appendInlineMarkdown(
        _ line: String,
        to out: NSMutableAttributedString,
        regularFont: NSFont,
        boldFont: NSFont,
        codeFont: NSFont,
        baseColor: NSColor,
        codeColor: NSColor,
        paragraphStyle: NSParagraphStyle
    ) {
        let ns = line as NSString
        let len = ns.length
        var i = 0
        var plainStart = 0

        func flushPlain(upTo end: Int) {
            guard end > plainStart else { return }
            let seg = ns.substring(with: NSRange(location: plainStart, length: end - plainStart))
            out.append(NSAttributedString(string: seg, attributes: [
                .font: regularFont,
                .foregroundColor: baseColor,
                .paragraphStyle: paragraphStyle,
            ]))
        }

        while i < len {
            let ch = ns.character(at: i)
            if ch == 42 && i + 1 < len && ns.character(at: i + 1) == 42 { // **
                let search = NSRange(location: i + 2, length: len - (i + 2))
                let close = ns.range(of: "**", options: [], range: search)
                if close.location != NSNotFound && close.location > i + 2 {
                    flushPlain(upTo: i)
                    let inner = ns.substring(with: NSRange(location: i + 2, length: close.location - (i + 2)))
                    appendInlineCode(inner, to: out, textFont: boldFont, codeFont: codeFont, baseColor: baseColor, codeColor: codeColor, paragraphStyle: paragraphStyle)
                    i = close.location + 2
                    plainStart = i
                    continue
                }
            } else if ch == 96 { // `
                let search = NSRange(location: i + 1, length: len - (i + 1))
                let close = ns.range(of: "`", options: [], range: search)
                if close.location != NSNotFound && close.location > i + 1 {
                    flushPlain(upTo: i)
                    let code = ns.substring(with: NSRange(location: i + 1, length: close.location - (i + 1)))
                    out.append(NSAttributedString(string: code, attributes: [
                        .font: codeFont,
                        .foregroundColor: codeColor,
                        .backgroundColor: codeColor.withAlphaComponent(palette.isDark ? 0.14 : 0.08),
                        .paragraphStyle: paragraphStyle,
                    ]))
                    i = close.location + 1
                    plainStart = i
                    continue
                }
            }
            i += 1
        }
        flushPlain(upTo: len)
    }

    private func appendInlineCode(
        _ text: String,
        to out: NSMutableAttributedString,
        textFont: NSFont,
        codeFont: NSFont,
        baseColor: NSColor,
        codeColor: NSColor,
        paragraphStyle: NSParagraphStyle
    ) {
        let ns = text as NSString
        let len = ns.length
        var i = 0
        var plainStart = 0
        while i < len {
            if ns.character(at: i) == 96 {
                let search = NSRange(location: i + 1, length: len - (i + 1))
                let close = ns.range(of: "`", options: [], range: search)
                if close.location != NSNotFound && close.location > i + 1 {
                    if i > plainStart {
                        out.append(NSAttributedString(string: ns.substring(with: NSRange(location: plainStart, length: i - plainStart)), attributes: [
                            .font: textFont,
                            .foregroundColor: baseColor,
                            .paragraphStyle: paragraphStyle,
                        ]))
                    }
                    out.append(NSAttributedString(string: ns.substring(with: NSRange(location: i + 1, length: close.location - (i + 1))), attributes: [
                        .font: codeFont,
                        .foregroundColor: codeColor,
                        .paragraphStyle: paragraphStyle,
                    ]))
                    i = close.location + 1
                    plainStart = i
                    continue
                }
            }
            i += 1
        }
        if plainStart < len {
            out.append(NSAttributedString(string: ns.substring(from: plainStart), attributes: [
                .font: textFont,
                .foregroundColor: baseColor,
                .paragraphStyle: paragraphStyle,
            ]))
        }
    }
}
