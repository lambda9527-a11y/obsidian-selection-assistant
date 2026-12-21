import AppKit
import CoreGraphics
import Foundation
import ImageIO
import Vision

// MARK: - Vision OCR

struct MacOcrResult {
    let ok: Bool
    let text: String
    let languageTag: String
    let error: String
}

enum MacVisionOcrEngine {
    static func availableLanguages() -> [String] {
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        do {
            let langs = try request.supportedRecognitionLanguages()
            var seen = Set<String>()
            var result: [String] = []
            for lang in langs where !lang.isEmpty && !seen.contains(lang) {
                seen.insert(lang)
                result.append(lang)
            }
            return result
        } catch {
            return []
        }
    }

    static func recognize(
        cgImage: CGImage,
        preferredLanguage: String,
        primaryTarget: String,
        secondaryTarget: String
    ) -> MacOcrResult {
        guard cgImage.width > 0 && cgImage.height > 0 else {
            return MacOcrResult(ok: false, text: "", languageTag: "", error: "截图图像为空，无法识别。")
        }

        let supported = availableLanguages()
        let trimmedPref = preferredLanguage.trimmingCharacters(in: .whitespacesAndNewlines)
        let explicitPreferred = !trimmedPref.isEmpty && trimmedPref.caseInsensitiveCompare("auto") != .orderedSame

        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true

        var selectedLangs: [String] = []
        if explicitPreferred {
            if let matched = matchLanguage(trimmedPref, in: supported) {
                selectedLangs = [matched]
            } else {
                selectedLangs = [trimmedPref]
            }
            request.automaticallyDetectsLanguage = false
        } else {
            let candidates = [
                primaryTarget.isEmpty ? "zh-Hans" : primaryTarget,
                secondaryTarget.isEmpty ? "en" : secondaryTarget,
                "zh-Hans",
                "en-US",
                "zh-Hant",
                "ja-JP",
                "ko-KR"
            ]
            for tag in candidates {
                if let matched = matchLanguage(tag, in: supported), !selectedLangs.contains(matched) {
                    selectedLangs.append(matched)
                }
            }
            // Keep false so Vision uses the bilingual CJK+Latin recognizer rather than
            // committing a mixed line to English-only (which corrupts CJK glyphs).
            request.automaticallyDetectsLanguage = false
        }

        if !selectedLangs.isEmpty {
            request.recognitionLanguages = selectedLangs
        }

        do {
            let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
            try handler.perform([request])
        } catch {
            return MacOcrResult(
                ok: false,
                text: "",
                languageTag: "",
                error: "macOS Vision OCR 识别失败：\(error.localizedDescription)"
            )
        }

        let observations = request.results ?? []
        var items: [OcrBoxItem] = []
        items.reserveCapacity(observations.count)
        for obs in observations {
            guard let candidate = obs.topCandidates(1).first else { continue }
            let txt = candidate.string.trimmingCharacters(in: .whitespacesAndNewlines)
            if !txt.isEmpty {
                items.append(OcrBoxItem(text: txt, box: obs.boundingBox))
            }
        }

        if items.isEmpty {
            return MacOcrResult(ok: false, text: "", languageTag: "", error: "未识别到文字。")
        }

        let orderedText = formatInReadingOrder(items)
        if orderedText.isEmpty {
            return MacOcrResult(ok: false, text: "", languageTag: "", error: "未识别到文字。")
        }

        let detectedTag: String
        if explicitPreferred {
            detectedTag = selectedLangs.first ?? trimmedPref
        } else {
            detectedTag = HelperUtils.containsChineseDominant(orderedText) ? "zh-Hans" : "en"
        }

        return MacOcrResult(ok: true, text: orderedText, languageTag: detectedTag, error: "")
    }

    static func recognizeFile(path: String, preferredLanguage: String = "auto") -> MacOcrResult {
        let trimmed = path.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, FileManager.default.fileExists(atPath: trimmed) else {
            return MacOcrResult(ok: false, text: "", languageTag: "", error: "图像文件不存在：\(trimmed)")
        }
        let url = URL(fileURLWithPath: trimmed)
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil),
              let cgImage = CGImageSourceCreateImageAtIndex(src, 0, nil) else {
            return MacOcrResult(ok: false, text: "", languageTag: "", error: "无法解码图像文件：\(trimmed)")
        }
        return recognize(
            cgImage: cgImage,
            preferredLanguage: preferredLanguage,
            primaryTarget: "zh-Hans",
            secondaryTarget: "en"
        )
    }

    private struct OcrBoxItem {
        let text: String
        let box: CGRect // Vision normalized bottom-left coordinates (y increases upward)
    }

    private final class VisualRow {
        var items: [OcrBoxItem] = []
        var sumCenterY: CGFloat = 0
        var sumHeight: CGFloat = 0

        var centerY: CGFloat {
            return items.isEmpty ? 0 : sumCenterY / CGFloat(items.count)
        }

        var avgHeight: CGFloat {
            return items.isEmpty ? 0 : sumHeight / CGFloat(items.count)
        }

        func add(_ item: OcrBoxItem) {
            items.append(item)
            sumCenterY += item.box.midY
            sumHeight += max(0.001, item.box.height)
        }
    }

    private static func formatInReadingOrder(_ items: [OcrBoxItem]) -> String {
        // Vision boundingBox uses bottom-left origin, so sort descending by midY (top -> bottom).
        let sorted = items.sorted { lhs, rhs in
            if abs(lhs.box.midY - rhs.box.midY) > 0.001 {
                return lhs.box.midY > rhs.box.midY
            }
            return lhs.box.minX < rhs.box.minX
        }

        var rows: [VisualRow] = []
        for item in sorted {
            var matchedRow: VisualRow?
            var bestDist = CGFloat.greatestFiniteMagnitude
            for row in rows {
                let tolerance = max(row.avgHeight, item.box.height) * 0.55
                let dist = abs(item.box.midY - row.centerY)
                if dist <= tolerance && dist < bestDist {
                    bestDist = dist
                    matchedRow = row
                }
            }
            if let row = matchedRow {
                row.add(item)
            } else {
                let row = VisualRow()
                row.add(item)
                rows.append(row)
            }
        }

        rows.sort { $0.centerY > $1.centerY }

        var lines: [String] = []
        lines.reserveCapacity(rows.count)
        for row in rows {
            let leftToRight = row.items.sorted { $0.box.minX < $1.box.minX }
            var line = ""
            for (idx, item) in leftToRight.enumerated() {
                if idx == 0 {
                    line = item.text
                } else {
                    let prev = leftToRight[idx - 1]
                    let gap = item.box.minX - prev.box.maxX
                    let prevLast = line.unicodeScalars.last
                    let nextFirst = item.text.unicodeScalars.first
                    let bothCjk = isCjk(prevLast) && isCjk(nextFirst)
                    if bothCjk && gap < row.avgHeight * 0.8 {
                        line += item.text
                    } else {
                        line += " " + item.text
                    }
                }
            }
            let trimmedLine = line.trimmingCharacters(in: .whitespacesAndNewlines)
            if !trimmedLine.isEmpty {
                lines.append(trimmedLine)
            }
        }
        return lines.joined(separator: "\n")
    }

    private static func isCjk(_ scalar: Unicode.Scalar?) -> Bool {
        guard let v = scalar?.value else { return false }
        return (v >= 0x4E00 && v <= 0x9FFF) ||
               (v >= 0x3400 && v <= 0x4DBF) ||
               (v >= 0x3040 && v <= 0x30FF) ||
               (v >= 0xAC00 && v <= 0xD7AF)
    }

    private static func matchLanguage(_ requested: String, in supported: [String]) -> String? {
        if supported.isEmpty { return requested }
        let lower = requested.lowercased()
        if let exact = supported.first(where: { $0.lowercased() == lower }) {
            return exact
        }
        let prefix = lower.split(separator: "-").first.map(String.init) ?? lower
        if let samePrefix = supported.first(where: { $0.lowercased().hasPrefix(prefix + "-") || $0.lowercased() == prefix }) {
            return samePrefix
        }
        return nil
    }
}

// MARK: - Screen Capture & Image Encoding

enum MacCaptureResult {
    case cancelled
    case captured(cgImage: CGImage, width: Int, height: Int)
    case failed(reason: String)
}

struct MacCaptureSaveOutcome {
    let ok: Bool
    let copiedToClipboard: Bool
    let savedPath: String
    let width: Int
    let height: Int
    let reason: String
}

enum MacCaptureEngine {
    static func captureInteractive(completion: @escaping (MacCaptureResult) -> Void) {
        let deliver: (MacCaptureResult) -> Void = { result in
            DispatchQueue.main.async {
                completion(result)
            }
        }

        let tempPath = (NSTemporaryDirectory() as NSString)
            .appendingPathComponent("osa_capture_\(UUID().uuidString).png")
        if FileManager.default.fileExists(atPath: tempPath) {
            try? FileManager.default.removeItem(atPath: tempPath)
        }

        DispatchQueue.global(qos: .userInitiated).async {
            let bgFm = FileManager.default
            let proc = Process()
            proc.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
            proc.arguments = ["-i", "-x", "-t", "png", tempPath]

            let stderrPipe = Pipe()
            proc.standardError = stderrPipe
            proc.standardOutput = Pipe()

            defer {
                try? bgFm.removeItem(atPath: tempPath)
            }

            do {
                try proc.run()
                proc.waitUntilExit()
            } catch {
                deliver(.failed(reason: "screencapture launch failed: \(error.localizedDescription)"))
                return
            }

            let errData = stderrPipe.fileHandleForReading.readDataToEndOfFile()
            let errText = String(data: errData, encoding: .utf8)?
                .trimmingCharacters(in: .whitespacesAndNewlines) ?? ""

            if proc.terminationStatus != 0 {
                if !bgFm.fileExists(atPath: tempPath) && errText.isEmpty {
                    deliver(.cancelled)
                } else {
                    deliver(.failed(reason: errText.isEmpty ? "screencapture exited with \(proc.terminationStatus)" : errText))
                }
                return
            }

            guard bgFm.fileExists(atPath: tempPath),
                  let attrs = try? bgFm.attributesOfItem(atPath: tempPath),
                  let fileSize = attrs[.size] as? NSNumber,
                  fileSize.int64Value > 0 else {
                deliver(.cancelled)
                return
            }

            let url = URL(fileURLWithPath: tempPath)
            let decodeOpts: CFDictionary = [kCGImageSourceShouldCacheImmediately: true] as CFDictionary
            guard let pngData = try? Data(contentsOf: url),
                  let src = CGImageSourceCreateWithData(pngData as CFData, nil),
                  let cgImage = CGImageSourceCreateImageAtIndex(src, 0, decodeOpts) else {
                deliver(.failed(reason: "failed-to-decode-capture"))
                return
            }

            deliver(.captured(cgImage: cgImage, width: cgImage.width, height: cgImage.height))
        }
    }

    static func commitCapturedImage(_ cgImage: CGImage, configuredSaveDir: String) -> MacCaptureSaveOutcome {
        let width = cgImage.width
        let height = cgImage.height
        guard width > 0 && height > 0 else {
            return MacCaptureSaveOutcome(
                ok: false,
                copiedToClipboard: false,
                savedPath: "",
                width: 0,
                height: 0,
                reason: "empty-bitmap"
            )
        }

        let copied = copyImageToPasteboard(cgImage)
        var saveErr = ""
        let savedPath = savePngToFile(cgImage, configuredSaveDir: configuredSaveDir, errorMessage: &saveErr)
        if !savedPath.isEmpty {
            return MacCaptureSaveOutcome(
                ok: true,
                copiedToClipboard: copied,
                savedPath: savedPath,
                width: width,
                height: height,
                reason: copied ? "ok" : "saved-clipboard-failed"
            )
        }
        return MacCaptureSaveOutcome(
            ok: copied,
            copiedToClipboard: copied,
            savedPath: "",
            width: width,
            height: height,
            reason: "save-failed:" + (saveErr.isEmpty ? "unknown" : saveErr)
        )
    }

    static func saveImageOnly(_ cgImage: CGImage, configuredSaveDir: String) -> String {
        guard cgImage.width > 0 && cgImage.height > 0 else { return "" }
        var ignored = ""
        return savePngToFile(cgImage, configuredSaveDir: configuredSaveDir, errorMessage: &ignored)
    }

    static func encodeForVisionLlm(
        _ cgImage: CGImage
    ) -> (ok: Bool, mimeType: String, base64: String, width: Int, height: Int) {
        guard cgImage.width > 0 && cgImage.height > 0 else {
            return (false, "image/png", "", 0, 0)
        }

        let maxEdge = max(cgImage.width, cgImage.height)
        let work: CGImage
        if maxEdge > 1568, let scaled = downscaleLongestEdge(cgImage, maxEdge: 1568) {
            work = scaled
        } else {
            work = cgImage
        }

        guard let pngData = encodeImage(work, type: "public.png" as CFString, quality: nil) else {
            return (false, "image/png", "", 0, 0)
        }
        if pngData.count <= 250 * 1024 {
            return (true, "image/png", pngData.base64EncodedString(), work.width, work.height)
        }

        let jpegType = "public.jpeg" as CFString
        guard var jpegData = encodeImage(work, type: jpegType, quality: 0.85) else {
            return (true, "image/png", pngData.base64EncodedString(), work.width, work.height)
        }

        var finalW = work.width
        var finalH = work.height
        if jpegData.count > 600 * 1024, let q75 = encodeImage(work, type: jpegType, quality: 0.75) {
            jpegData = q75
        }
        if jpegData.count > 650 * 1024 {
            let work1280: CGImage
            if max(work.width, work.height) > 1280, let scaled = downscaleLongestEdge(work, maxEdge: 1280) {
                work1280 = scaled
            } else {
                work1280 = work
            }
            if let q72 = encodeImage(work1280, type: jpegType, quality: 0.72) {
                jpegData = q72
                finalW = work1280.width
                finalH = work1280.height
            }
        }

        return (true, "image/jpeg", jpegData.base64EncodedString(), finalW, finalH)
    }

    static func pickFolderDialog(initialDir: String) -> String? {
        let runPanel: () -> String? = {
            let panel = NSOpenPanel()
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.allowsMultipleSelection = false
            panel.canCreateDirectories = true
            panel.prompt = "选择"
            panel.message = "选择截图默认保存目录"

            let trimmed = initialDir.trimmingCharacters(in: .whitespacesAndNewlines)
            var isDir: ObjCBool = false
            if !trimmed.isEmpty && FileManager.default.fileExists(atPath: trimmed, isDirectory: &isDir), isDir.boolValue {
                panel.directoryURL = URL(fileURLWithPath: trimmed, isDirectory: true)
            } else {
                panel.directoryURL = URL(fileURLWithPath: HelperUtils.picturesFolderPath(), isDirectory: true)
            }

            NSApp.activate(ignoringOtherApps: true)
            let response = panel.runModal()
            if response == .OK, let url = panel.url {
                return url.path
            }
            return nil
        }

        if Thread.isMainThread {
            return runPanel()
        }
        var picked: String?
        DispatchQueue.main.sync {
            picked = runPanel()
        }
        return picked
    }

    // MARK: - Helpers

    private static func copyImageToPasteboard(_ cgImage: CGImage) -> Bool {
        let pngData = encodeImage(cgImage, type: "public.png" as CFString, quality: nil)
        let nsImage = NSImage(cgImage: cgImage, size: NSSize(width: cgImage.width, height: cgImage.height))
        let writePb: () -> Bool = {
            let pb = NSPasteboard.general
            pb.clearContents()
            var ok = pb.writeObjects([nsImage])
            if let pngData = pngData {
                ok = pb.setData(pngData, forType: .png) || ok
            }
            return ok
        }

        if Thread.isMainThread {
            return writePb()
        }
        var copied = false
        DispatchQueue.main.sync {
            copied = writePb()
        }
        return copied
    }

    private static func savePngToFile(
        _ cgImage: CGImage,
        configuredSaveDir: String,
        errorMessage: inout String
    ) -> String {
        errorMessage = ""
        let trimmed = configuredSaveDir.trimmingCharacters(in: .whitespacesAndNewlines)
        let targetDir = trimmed.isEmpty ? HelperUtils.picturesFolderPath() : trimmed
        let fm = FileManager.default

        do {
            if !fm.fileExists(atPath: targetDir) {
                try fm.createDirectory(atPath: targetDir, withIntermediateDirectories: true, attributes: nil)
            }
            let formatter = DateFormatter()
            formatter.locale = Locale(identifier: "en_US_POSIX")
            formatter.dateFormat = "yyyyMMdd_HHmmss_SSS"
            let timestamp = formatter.string(from: Date())

            var fullPath = (targetDir as NSString).appendingPathComponent("Screenshot_\(timestamp).png")
            var suffix = 1
            while fm.fileExists(atPath: fullPath) && suffix < 100 {
                fullPath = (targetDir as NSString).appendingPathComponent("Screenshot_\(timestamp)_\(suffix).png")
                suffix += 1
            }

            guard let pngData = encodeImage(cgImage, type: "public.png" as CFString, quality: nil) else {
                errorMessage = "png-encode-failed"
                return ""
            }
            try pngData.write(to: URL(fileURLWithPath: fullPath), options: .atomic)
            return fullPath
        } catch {
            errorMessage = error.localizedDescription
            return ""
        }
    }

    private static func encodeImage(_ cgImage: CGImage, type: CFString, quality: CGFloat?) -> Data? {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data as CFMutableData, type, 1, nil) else {
            return nil
        }
        var props: [CFString: Any] = [:]
        if let quality = quality {
            props[kCGImageDestinationLossyCompressionQuality] = quality
        }
        CGImageDestinationAddImage(dest, cgImage, props.isEmpty ? nil : props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            return nil
        }
        return data as Data
    }

    private static func downscaleLongestEdge(_ src: CGImage, maxEdge: Int) -> CGImage? {
        let curMax = max(src.width, src.height)
        if curMax <= maxEdge { return src }
        let ratio = Double(maxEdge) / Double(curMax)
        let dstW = max(1, Int((Double(src.width) * ratio).rounded()))
        let dstH = max(1, Int((Double(src.height) * ratio).rounded()))

        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: dstW,
            height: dstH,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else {
            return nil
        }
        ctx.interpolationQuality = .high
        ctx.draw(src, in: CGRect(x: 0, y: 0, width: dstW, height: dstH))
        return ctx.makeImage()
    }
}
