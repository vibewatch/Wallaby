import SwiftUI
import WallabyCore

/// Connects to the reader's own Wallaby with an address and an API token, or a link from its QR code.
struct ConnectView: View {
    @Environment(AppModel.self) private var app
    @State private var address = ""
    @State private var token = ""
    @State private var connecting = false
    @State private var error: String?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                Label("Wallaby", systemImage: "book.pages")
                    .font(.title2.bold())
                    .foregroundStyle(Color.accentColor)
                Text("Your reading,\nin your pocket.")
                    .font(.system(.largeTitle, design: .serif).bold())
                Text("Connect to your own Wallaby to read saved articles anywhere, listen to them, and save new ones from any app.")
                    .foregroundStyle(.secondary)
                VStack(alignment: .leading, spacing: 12) {
                    step(1, "Open Settings → API access in Wallaby and create a token for this phone.")
                    step(2, "Scan the QR code it shows with your camera to connect in one step.")
                    step(3, "Or enter the address and paste the token below.")
                }
                .padding()
                .background(RoundedRectangle(cornerRadius: 20).fill(Color(.secondarySystemBackground)))

                if let notice = error ?? app.linkError ?? (app.rejectedAddress != nil ? "Your API token was rejected or revoked. Connect again with a new token from Settings." : nil) {
                    Label(notice, systemImage: "exclamationmark.triangle")
                        .foregroundStyle(.red)
                        .accessibilityLabel("Problem: \(notice)")
                }
                TextField("Instance address", text: $address, prompt: Text("read.example.com"))
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("address")
                SecureField("API token", text: $token)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier("token")
                Button {
                    connect()
                } label: {
                    HStack {
                        if connecting { ProgressView() }
                        Text(connecting ? "Connecting…" : "Connect")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(connecting || address.isEmpty || token.isEmpty)
                .accessibilityIdentifier("connect")
            }
            .padding(24)
        }
        .onAppear { if address.isEmpty, let rejected = app.rejectedAddress { address = rejected } }
    }

    private func step(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text("\(number)")
                .font(.callout.bold())
                .foregroundStyle(.white)
                .frame(width: 28, height: 28)
                .background(Circle().fill(Color.accentColor))
                .accessibilityHidden(true)
            Text(text)
        }
        .accessibilityElement(children: .combine)
    }

    private func connect() {
        error = nil
        let normalized: String
        do {
            normalized = try AddressesKt.instanceAddress(input: address)
        } catch {
            self.error = error.message
            return
        }
        let connection = Connection(baseUrl: normalized, token: token.trimmingCharacters(in: .whitespacesAndNewlines))
        connecting = true
        Task {
            defer { connecting = false }
            do {
                try await ClientsKt.wallabyApi(connection: connection).verify()
                app.connect(connection)
            } catch {
                self.error = error.message
            }
        }
    }
}
