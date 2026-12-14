import Foundation

/// The two calls the share sheet makes (docs/reference/api.md): save a link, upload a PDF. Kept to plain
/// URLSession so the extension stays small; the app itself uses the shared Kotlin client.
struct ShareClient {
    static let maxPdfBytes = 25 * 1024 * 1024

    struct Failure: LocalizedError {
        let message: String
        var errorDescription: String? { message }
    }

    struct Saved {
        let id: String
        let title: String
        let created: Bool
    }

    private struct Entry: Decodable {
        let id: String
        let url: String
        let title: String?
    }

    private struct ErrorBody: Decodable {
        struct Detail: Decodable { let message: String? }
        let error: Detail?
    }

    let connection: StoredConnection

    func save(url: String) async throws -> Saved {
        var request = request()
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(["url": url])
        return try await send(request)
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

    private func request() -> URLRequest {
        var request = URLRequest(url: URL(string: connection.baseUrl + "/api/entries")!, timeoutInterval: 60)
        request.httpMethod = "POST"
        request.setValue("Bearer \(connection.token)", forHTTPHeaderField: "Authorization")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        return request
    }

    private func send(_ request: URLRequest) async throws -> Saved {
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(status) else {
            if status == 401 { throw Failure(message: "Your API token was rejected. Open Wallaby to connect again.") }
            let message = (try? JSONDecoder().decode(ErrorBody.self, from: data))?.error?.message
            throw Failure(message: message ?? "The instance answered \(status).")
        }
        let entry = try JSONDecoder().decode(Entry.self, from: data)
        return Saved(id: entry.id, title: entry.title?.isEmpty == false ? entry.title! : entry.url, created: status == 201)
    }
}
