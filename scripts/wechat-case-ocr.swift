import Foundation
import ImageIO
import PDFKit
import Vision

struct PageText: Encodable {
    let file: Int
    let page: Int
    let text: String
}

func render(_ page: PDFPage) -> CGImage? {
    let bounds = page.bounds(for: .mediaBox)
    guard bounds.width > 0, bounds.height > 0 else { return nil }
    let scale = 2000 / max(bounds.width, bounds.height)
    guard let context = CGContext(
        data: nil, width: Int(ceil(bounds.width * scale)), height: Int(ceil(bounds.height * scale)),
        bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }
    context.setFillColor(CGColor(gray: 1, alpha: 1))
    context.fill(CGRect(x: 0, y: 0, width: context.width, height: context.height))
    context.scaleBy(x: scale, y: scale)
    context.translateBy(x: -bounds.minX, y: -bounds.minY)
    page.draw(with: .mediaBox, to: context)
    return context.makeImage()
}

func imageAt(_ url: URL) -> CGImage? {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
    let options = [
        kCGImageSourceCreateThumbnailFromImageAlways: true,
        kCGImageSourceCreateThumbnailWithTransform: true,
        kCGImageSourceThumbnailMaxPixelSize: 2400
    ] as CFDictionary
    return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
}

func recognize(_ image: CGImage?) -> String? {
    guard let image else { return nil }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.recognitionLanguages = ["zh-Hans", "en-US"]
    request.usesLanguageCorrection = false
    do {
        try VNImageRequestHandler(cgImage: image).perform([request])
        let lines = request.results?.compactMap { $0.topCandidates(1).first?.string } ?? []
        return lines.isEmpty ? nil : String(lines.joined(separator: "\n").prefix(5000))
    } catch {
        return nil
    }
}

var pages: [PageText] = []
for (index, file) in CommandLine.arguments.dropFirst().prefix(3).enumerated() {
    let url = URL(fileURLWithPath: file)
    if url.pathExtension.lowercased() == "pdf", let pdf = PDFDocument(url: url) {
        for pageIndex in 0..<min(2, pdf.pageCount) {
            autoreleasepool {
                if let page = pdf.page(at: pageIndex), let text = recognize(render(page)) {
                    pages.append(PageText(file: index, page: pageIndex + 1, text: text))
                }
            }
        }
    } else if let text = recognize(imageAt(url)) {
        pages.append(PageText(file: index, page: 1, text: text))
    }
}
print(String(decoding: try JSONEncoder().encode(pages), as: UTF8.self))
