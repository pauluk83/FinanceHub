import UIKit
import Vision
import VisionKit

/// What a scanned receipt gave up: the total, the date and the shop. Anything
/// the reader cannot be sure of comes back empty, so the page can leave that
/// field alone rather than fill it with a guess.
///
/// The photo itself is never stored. It is read once in memory and released, so
/// nothing has to be backed up, synced, restored or cleaned up later — the row
/// keeps only the figures the scan produced.
struct ReceiptReading {
    let amount: String
    let date: String
    let merchant: String
}

/// Reads a scan with Vision. The totals line wins when there is one, because the
/// largest number on a receipt is as likely to be a card number as the bill.
enum ReceiptReader {
    static func read(_ image: UIImage) -> ReceiptReading? {
        guard let cgImage = image.cgImage else { return nil }
        let request = VNRecognizeTextRequest()
        request.recognitionLevel = .accurate
        request.usesLanguageCorrection = true
        request.recognitionLanguages = ["en-GB", "en-US"]

        let handler = VNImageRequestHandler(cgImage: cgImage, options: [:])
        try? handler.perform([request])

        let lines = (request.results ?? [])
            .compactMap { $0.topCandidates(1).first?.string }
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
        guard !lines.isEmpty else { return nil }

        return ReceiptReading(
            amount: total(in: lines),
            date: date(in: lines),
            merchant: merchant(in: lines),
        )
    }

    private static let money = try? NSRegularExpression(
        pattern: "(?i)(?:£|gbp)\\s*(\\d{1,4}(?:[.,]\\d{3})*|\\d+)(?:[.,](\\d{2}))?|(?<![\\d.])(\\d{1,4}(?:[.,]\\d{3})*|\\d+)[.,](\\d{2})(?![\\d])",
    )

    private static func pence(_ line: String) -> [Int] {
        guard let money else { return [] }
        let range = NSRange(line.startIndex..<line.endIndex, in: line)
        return money.matches(in: line, range: range).compactMap { match in
            func group(_ index: Int) -> String? {
                let matchRange = match.range(at: index)
                guard matchRange.location != NSNotFound, let swiftRange = Range(matchRange, in: line) else { return nil }
                return String(line[swiftRange])
            }
            // Either "£12.34" (pounds, pence) or a bare "12.34".
            let poundsText = group(1) ?? group(3) ?? ""
            let penceText = group(2) ?? group(4) ?? "00"
            let pounds = Int(poundsText.replacingOccurrences(of: ",", with: "").replacingOccurrences(of: ".", with: "")) ?? 0
            let pence = Int(penceText.prefix(2)) ?? 0
            return pounds * 100 + pence
        }
    }

    private static func total(in lines: [String]) -> String {
        let totalLines = lines.filter {
            let lowered = $0.lowercased()
            return lowered.contains("total") && !lowered.contains("sub")
        }
        for line in totalLines.reversed() {
            if let value = pence(line).max(), value > 0 {
                return String(format: "%.2f", Double(value) / 100)
            }
        }
        if let value = lines.flatMap(pence).max(), value > 0 {
            return String(format: "%.2f", Double(value) / 100)
        }
        return ""
    }

    private static let numericDate = try? NSRegularExpression(pattern: "\\b(\\d{1,2})[/.\\-](\\d{1,2})[/.\\-](\\d{2,4})\\b")
    private static let namedDate = try? NSRegularExpression(
        pattern: "(?i)\\b(\\d{1,2})\\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\s+(\\d{2,4})\\b",
    )
    private static let isoDate = try? NSRegularExpression(pattern: "\\b(\\d{4})-(\\d{2})-(\\d{2})\\b")
    private static let months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"]

    private static func date(in lines: [String]) -> String {
        let text = lines.joined(separator: " ")
        let range = NSRange(text.startIndex..<text.endIndex, in: text)

        func group(_ match: NSTextCheckingResult, _ index: Int) -> String? {
            let matchRange = match.range(at: index)
            guard matchRange.location != NSNotFound, let swiftRange = Range(matchRange, in: text) else { return nil }
            return String(text[swiftRange])
        }

        if let regex = isoDate, let match = regex.firstMatch(in: text, range: range),
           let year = group(match, 1).flatMap(Int.init), let month = group(match, 2).flatMap(Int.init), let day = group(match, 3).flatMap(Int.init) {
            return stamp(year: year, month: month, day: day)
        }
        if let regex = namedDate, let match = regex.firstMatch(in: text, range: range),
           let day = group(match, 1).flatMap(Int.init),
           let monthName = group(match, 2)?.lowercased().prefix(3),
           let month = months.firstIndex(of: String(monthName)).map({ $0 + 1 }),
           let rawYear = group(match, 3).flatMap(Int.init) {
            return stamp(year: rawYear < 100 ? 2000 + rawYear : rawYear, month: month, day: day)
        }
        if let regex = numericDate, let match = regex.firstMatch(in: text, range: range),
           let day = group(match, 1).flatMap(Int.init),
           let month = group(match, 2).flatMap(Int.init),
           let rawYear = group(match, 3).flatMap(Int.init) {
            // A UK receipt, so 03/12/2026 is the third of December.
            return stamp(year: rawYear < 100 ? 2000 + rawYear : rawYear, month: month, day: day)
        }
        return ""
    }

    private static func stamp(year: Int, month: Int, day: Int) -> String {
        guard (1...12).contains(month), (1...31).contains(day), (2000...2100).contains(year) else { return "" }
        return String(format: "%04d-%02d-%02d", year, month, day)
    }

    private static let merchantNoise: Set<String> = [
        "total", "subtotal", "vat", "tax", "change", "cash", "card", "receipt", "thank", "thanks",
        "tel", "phone", "www", "date", "time", "invoice", "order", "customer", "duplicate",
    ]

    private static func merchant(in lines: [String]) -> String {
        for line in lines.prefix(8) {
            let words = line.split(separator: " ")
            let letters = line.filter(\.isLetter)
            guard letters.count >= 3, line.count <= 40 else { continue }
            let lowered = line.lowercased()
            if merchantNoise.contains(where: { lowered.contains($0) }) { continue }
            if words.allSatisfy({ $0.allSatisfy(\.isNumber) }) { continue }
            return line.replacingOccurrences(of: "  ", with: " ")
        }
        return ""
    }
}

/// Presents Apple's document camera and hands back what the page needs. It keeps
/// itself alive for the scan, because the camera controller does not.
@MainActor
final class ReceiptScanner: NSObject, VNDocumentCameraViewControllerDelegate {
    /// `(reading, cancelled)`: closing the camera is not a failure, so the page
    /// can leave the form exactly as it was instead of showing an error.
    private let completion: (ReceiptReading?, Bool) -> Void
    private var selfRetain: ReceiptScanner?
    private var finished = false

    init(completion: @escaping (ReceiptReading?, Bool) -> Void) {
        self.completion = completion
        super.init()
    }

    /// False when the phone (or a simulator) has no document camera, so the
    /// bridge can say why instead of opening nothing.
    func start(from host: UIViewController) -> Bool {
        guard VNDocumentCameraViewController.isSupported else { return false }
        let controller = VNDocumentCameraViewController()
        controller.delegate = self
        selfRetain = self
        host.present(controller, animated: true)
        return true
    }

    // VisionKit calls these on the main thread, but the protocol itself is not
    // actor-isolated, so each one says so instead of leaving a concurrency
    // warning behind.
    nonisolated func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
        MainActor.assumeIsolated {
            guard scan.pageCount > 0 else { return finish(nil, controller: controller) }
            let image = scan.imageOfPage(at: 0)
            finish(ReceiptReader.read(image), controller: controller)
        }
    }

    nonisolated func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) {
        MainActor.assumeIsolated {
            finish(nil, cancelled: true, controller: controller)
        }
    }

    nonisolated func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: Error) {
        MainActor.assumeIsolated {
            finish(nil, controller: controller)
        }
    }

    private func finish(_ reading: ReceiptReading?, cancelled: Bool = false, controller: UIViewController) {
        guard !finished else { return }
        finished = true
        controller.dismiss(animated: true) { [completion, selfRetain] in
            completion(reading, cancelled)
            _ = selfRetain // released with this closure
        }
    }
}
