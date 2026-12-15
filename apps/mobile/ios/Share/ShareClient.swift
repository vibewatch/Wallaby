import Foundation

/// The calls the share sheet makes (docs/reference/api.md): save a link or upload a PDF, then tag it. Kept to plain
/// URLSession so the extension stays small; the app itself uses the shared Kotlin client.
struct ShareClient {
    static let maxPdfBytes = 25 * 1024 * 1024

    /// Follows no redirect, so the token goes only to the connected address (as in the app's client).
    private static let session = URLSession(configuration: .ephemeral, delegate: NoRedirects(), delegateQueue: nil)

    private final class NoRedirects: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest) async -> URLRequest? { nil }
    }

    struct Failure: LocalizedError {
        let message: String
        var code: String? = nil
        var errorDescription: String? { message }
    }

    struct Saved {
        let id: String
        let title: String
        let created: Bool
        let tags: [String]
    }

    private struct Entry: Decodable {
        let id: String
        let url: String
        let title: String?
        let tags: [String]?
    }

    private struct Tag: Decodable {
        let label: String
        let entryCount: Int?
    }

    private struct ErrorBody: Decodable {
        struct Detail: Decodable { let message: String?; let code: String? }
        let error: Detail?
    }

    let connection: StoredConnection

    func save(url: String) async throws -> Saved {
        var request = request()
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["url": url])
        return try await send(request)
    }

    /// The reader's tag labels, most used first.
    func tags() async throws -> [String] {
        let data = try await check(Self.session.data(for: request("GET", "tags")))
        return try JSONDecoder().decode([Tag].self, from: data)
            .sorted { ($0.entryCount ?? 0, $1.label.lowercased()) > ($1.entryCount ?? 0, $0.label.lowercased()) }
            .map(\.label)
    }

    enum Followed { case new(String), existing(String) }

    /// Follows the site of [url] by its RSS or Atom feed. The instance's `feed_not_found` and
    /// `feed_unavailable` come back as a `Failure` with that `code`.
    func follow(url: String) async throws -> Followed {
        struct Feed: Decodable { let url: String; let title: String?; let siteUrl: String? }
        var request = request("POST", "feeds")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["url": url])
        let (data, response) = try await Self.session.data(for: request)
        let feed = try JSONDecoder().decode(Feed.self, from: try check((data, response)))
        let title = feed.title?.isEmpty == false ? feed.title! : (feed.siteUrl ?? feed.url)
        return (response as? HTTPURLResponse)?.statusCode == 201 ? .new(title) : .existing(title)
    }

    /// Replaces the saved article's tags.
    func setTags(id: String, tags: [String]) async throws {
        var request = request("PATCH", "entries/\(id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? id)")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["tags": tags])
        _ = try await check(Self.session.data(for: request))
    }

    func upload(name: String, data: Data) async throws -> Saved {
        let boundary = "wallaby-\(UUID().uuidString)"
        let safeName = name.replacingOccurrences(of: "[\"\\r\\n\\\\]", with: "_", options: .regularExpression)
        var body = Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"\(safeName)\"\r\nContent-Type: application/pdf\r\n\r\n".utf8)
        body.append(data)
        body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        var request = request()
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        request.httpBody = body
        return try await send(request)
    }

    private func request(_ method: String = "POST", _ path: String = "entries") -> URLRequest {
        var request = URLRequest(url: URL(string: connection.baseUrl + "/api/" + path)!, timeoutInterval: 60)
        request.httpMethod = method
        request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        // Names this request in the instance's log, as the app's requests do.
        request.setValue(UUID().uuidString, forHTTPHeaderField: "X-Request-Id")
        return request
    }

    private func send(_ request: URLRequest) async throws -> Saved {
        let (data, response) = try await Self.session.data(for: request)
        _ = try check((data, response))
        let entry = try JSONDecoder().decode(Entry.self, from: data)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        return Saved(id: entry.id, title: entry.title?.isEmpty == false ? entry.title! : entry.url, created: status == 201, tags: entry.tags ?? [])
    }

    /// The body of a successful answer; otherwise the instance's message as an error.
    private func check(_ answer: (Data, URLResponse)) throws -> Data {
        let (data, response) = answer
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(status) else {
            if status == 401 { throw Failure(message: "Your API token was rejected. Open Wallaby to connect again.") }
            let detail = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error
            throw Failure(message: detail?.message ?? "The instance answered \(status).", code: detail?.code)
        }
        return data
    }
}
