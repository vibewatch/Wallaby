import UIKit
import Vision

/// Reads the text in a photo of a page, on the phone with Vision: nothing is sent anywhere. Lines
/// come top to bottom with their breaks; the instance joins them, mending words hyphenated across them.
enum TextScan {
    enum Failure: LocalizedError {
        case unreadable
        var errorDescription: String? { "The photo could not be read." }
    }

    static func read(_ image: UIImage) async throws -> String {
        guard let cgImage = image.cgImage else { throw Failure.unreadable }
        let orientation = CGImagePropertyOrientation(image.imageOrientation)
        return try await Task.detached(priority: .userInitiated) {
            let request = VNRecognizeTextRequest()
            request.recognitionLevel = .accurate
            request.usesLanguageCorrection = true
            try VNImageRequestHandler(cgImage: cgImage, orientation: orientation).perform([request])
            let lines = (request.results ?? [])
                // Vision's origin is the bottom left: the highest line first.
                .sorted { $0.boundingBox.maxY > $1.boundingBox.maxY }
                .compactMap { $0.topCandidates(1).first?.string }
            return lines.joined(separator: "\n")
        }.value
    }
}

private extension CGImagePropertyOrientation {
    init(_ orientation: UIImage.Orientation) {
        switch orientation {
        case .up: self = .up
        case .down: self = .down
        case .left: self = .left
        case .right: self = .right
        case .upMirrored: self = .upMirrored
        case .downMirrored: self = .downMirrored
        case .leftMirrored: self = .leftMirrored
        case .rightMirrored: self = .rightMirrored
        @unknown default: self = .up
        }
    }
}
