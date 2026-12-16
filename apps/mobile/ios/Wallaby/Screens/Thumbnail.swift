import ImageIO
import SwiftUI
import UIKit
import WallabyCore

/// A small picture for a list row. It is decoded once, off the main thread and only as large as it
/// is drawn (a preview from another site can be thousands of pixels wide), and kept decoded in
/// memory, so scrolling back past a row shows it again without decoding it again.
struct Thumbnail: View {
    let url: URL
    /// The side of the square it fills, in points.
    let side: CGFloat
    @Environment(\.displayScale) private var scale
    /// The picture decoded here, with its address: a row given another address doesn't show it.
    @State private var loaded: (url: URL, image: UIImage)?

    var body: some View {
        Group {
            if let image = Thumbnails.cached(url) ?? loaded.flatMap({ $0.url == url ? $0.image : nil }) {
                Image(uiImage: image).resizable().scaledToFill()
            } else {
                Color(.secondarySystemBackground)
            }
        }
        .frame(width: side, height: side)
        .task(id: url) {
            guard Thumbnails.cached(url) == nil else { return }
            let address = url
            if let image = await Thumbnails.load(address, fill: side * scale) { loaded = (url: address, image: image) }
        }
    }
}

/// Decoded thumbnails, by address. NSCache lets the system take them back under memory pressure.
enum Thumbnails {
    private static let decoded: NSCache<NSURL, UIImage> = {
        let cache = NSCache<NSURL, UIImage>()
        cache.countLimit = 300
        return cache
    }()

    /// The connected instance's host, which may be on the reader's own network; set by [AppModel].
    static var instanceHost: String?

    static func cached(_ url: URL) -> UIImage? { decoded.object(forKey: url as NSURL) }

    /// Forgets every decoded picture: the phone was disconnected or switched to another account.
    static func clear() { decoded.removeAllObjects() }

    /// The picture at [url], decoded so that its shorter side is about [fill] pixels: enough to fill a
    /// square of that size. The bytes come through URLSession's cache, so it is downloaded once.
    static func load(_ url: URL, fill: CGFloat) async -> UIImage? {
        if let kept = cached(url) { return kept }
        // A preview address comes from the article: one on this phone's own network (the router, a
        // printer) is never fetched, unless it is the instance itself.
        guard let host = url.host?.lowercased() else { return nil }
        if host != instanceHost, AddressesKt.isPrivateHost(host: host) { return nil }
        guard let (data, response) = try? await URLSession.shared.data(from: url) else { return nil }
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) { return nil }
        let image = await Task.detached(priority: .utility) { downsample(data, fill: fill) }.value
        if let image { decoded.setObject(image, forKey: url as NSURL) }
        return image
    }

    /// Decodes [data] straight to a bitmap whose shorter side is [fill] pixels (never larger than the
    /// original), without first decoding the whole picture.
    static func downsample(_ data: Data, fill: CGFloat) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let side = Double(fill)
        var longest = side
        if let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
           let width = (properties[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
           let height = (properties[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue,
           width > 0, height > 0 {
            longest = min(max(width, height), side * max(width, height) / min(width, height))
        }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: max(1, Int(longest.rounded(.up))),
        ]
        guard let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}
