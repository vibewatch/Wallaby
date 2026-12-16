import SwiftUI
import WallabyCore

/// Connects to the reader's own Wallaby: by signing in with the account (and its two-step code),
/// which makes a token for this phone, or with an API token or the link from its QR code.
struct ConnectView: View {
    @Environment(AppModel.self) private var app
    @State private var address = ""
    @State private var withToken = false
    @State private var username = ""
    @State private var password = ""
    @State private var code = ""
    @State private var pending: SignInStep.NeedsCode?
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
                Picker("Connect with", selection: $withToken) {
                    Text("Your account").tag(false)
                    Text("API token").tag(true)
                }
                .pickerStyle(.segmented)
                .onChange(of: withToken) { _, _ in error = nil; pending = nil; code = "" }
                .accessibilityIdentifier("connect-with")
                if withToken {
                    VStack(alignment: .leading, spacing: 12) {
                        step(1, "Open Settings → API access in Wallaby and create a token for this phone.")
                        step(2, "Scan the QR code it shows with your camera to connect in one step.")
                        step(3, "Or enter the address and paste the token below.")
                    }
                    .padding()
                    .background(RoundedRectangle(cornerRadius: 20).fill(Color(.secondarySystemBackground)))
                }

                if let notice = error ?? app.linkError ?? (app.rejectedAddress != nil ? "Your API token was rejected or revoked. Connect again with a new token from Settings; changes made offline are sent once you do." : nil) {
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
                if withToken {
                    SecureField("API token", text: $token)
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("token")
                } else if let pending {
                    Text(pending.byEmail ? "Enter the code we emailed to \(pending.destination ?? "you")." : "Enter the code from your authenticator app, or one of your recovery codes.")
                    TextField("Code", text: $code)
                        .textContentType(.oneTimeCode)
                        .keyboardType(pending.byEmail ? .numberPad : .asciiCapable)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("code")
                    Button("Start again") { self.pending = nil; code = ""; error = nil }
                } else {
                    TextField("Username or email", text: $username)
                        .textContentType(.username)
                        .keyboardType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("username")
                    SecureField("Password", text: $password)
                        .textContentType(.password)
                        .textFieldStyle(.roundedBorder)
                        .accessibilityIdentifier("password")
                        .onSubmit { if ready { connect() } }
                }
                Button {
                    connect()
                } label: {
                    HStack {
                        if connecting { ProgressView() }
                        Text(connecting ? "Connecting…" : withToken ? "Connect" : pending != nil ? "Verify" : "Sign in")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.large)
                .disabled(connecting || !ready)
                .accessibilityIdentifier("connect")
                Text(withToken ? "The token is kept in the Keychain on this device." : "Signing in makes a token for this phone, listed under Settings → API access, where you can revoke it. Your password isn’t kept.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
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

    private var ready: Bool {
        if address.isEmpty { return false }
        if withToken { return !token.isEmpty }
        if pending != nil { return !code.isEmpty }
        return !username.isEmpty && !password.isEmpty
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
        if !withToken {
            signIn(normalized)
            return
        }
        let connection = Connection(baseUrl: normalized, token: token.trimmingCharacters(in: .whitespacesAndNewlines), account: nil)
        connecting = true
        Task {
            defer { connecting = false }
            do {
                // The token's account goes with the connection, so another account's token on the
                // same instance never receives this one's offline changes.
                let account = try await ClientsKt.wallabyApi(connection: connection).verify()
                app.connect(Connection(baseUrl: connection.baseUrl, token: connection.token, account: account.id))
            } catch {
                self.error = error.message
            }
        }
    }

    /// Signs in with the account, then with the two-step code when one is asked for.
    private func signIn(_ baseUrl: String) {
        connecting = true
        let client = ClientsKt.accountSignIn(baseUrl: baseUrl, deviceName: "\(UIDevice.current.name) (iOS app)")
        let waiting = pending
        Task {
            defer { connecting = false }
            do {
                let step: SignInStep
                if let waiting {
                    step = try await client.confirm(step: waiting, code: code)
                } else {
                    step = try await client.signIn(username: username, password: password)
                }
                if let connected = step as? SignInStep.Connected {
                    password = ""
                    app.connect(connected.connection)
                } else if let needs = step as? SignInStep.NeedsCode {
                    pending = needs
                    code = ""
                }
            } catch {
                self.error = error.message
            }
        }
    }
}
