// Runs locally on the single file selected in the native dialog. Never uploads the file.
import Foundation
import PDFKit
import Vision
import ImageIO

func recognize(_ image: CGImage) throws -> String {
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    try VNImageRequestHandler(cgImage: image).perform([request])
    return (request.results ?? []).compactMap { $0.topCandidates(1).first?.string }.joined(separator: "\n")
}

func extract(_ url: URL) throws -> String {
    if url.pathExtension.lowercased() == "pdf" {
        guard let pdf = PDFDocument(url: url), !pdf.isLocked else { return "" }
        var result = ""
        for index in 0..<min(40, pdf.pageCount) {
            guard let page = pdf.page(at: index) else { continue }
            var content = page.string ?? ""
            if content.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                let thumb = page.thumbnail(of: NSSize(width: 1500, height: 1900), for: .mediaBox)
                if let image = thumb.cgImage(forProposedRect: nil, context: nil, hints: nil) {
                    content = try recognize(image)
                }
            }
            result += "\n\n" + String(content.prefix(16001))
            if result.utf16.count > 16000 { break }
        }
        // The parent detects truncation before the learner can submit.
        if pdf.pageCount > 40 { result += "\u{000C}" }
        return result
    }
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 3000
          ] as CFDictionary) else { return "" }
    return try recognize(image)
}
do {
    print(try extract(URL(fileURLWithPath: CommandLine.arguments[1])), terminator: "")
} catch { exit(1) }
