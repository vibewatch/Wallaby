import SwiftUI
import WallabyCore

private let languages: [(String, String)] = [
    ("zh-CN", "Chinese (Simplified)"), ("zh-TW", "Chinese (Traditional)"), ("ja", "Japanese"), ("ko", "Korean"),
    ("es", "Spanish"), ("fr", "French"), ("de", "German"), ("pt", "Portuguese"), ("en", "English"),
]
private let briefingTimes = ["05:30", "06:00", "06:30", "07:00", "07:30", "08:00", "09:00"]

/// The reader's settings on the instance (shared with the web) and this phone's offline library.
struct SettingsScreen: View {
    let graph: WallabyGraph
    @Environment(AppModel.self) private var app
    @State private var preferences: Preferences?
    @State private var error: String?
    @State private var offlineEnabled = AppModel.shared.settings.offlineEnabled
    @State private var limit = AppModel.shared.settings.offlineLimitMb
    @State private var used: Int64 = 0
    @State private var saving = false
    @State private var confirmClear = false
    @State private var diagnosticsCopied = false
    @State private var notifyBriefing = AppModel.shared.settings.briefingNotifications
    @State private var offerCopied = AppModel.shared.settings.offerCopiedLinks
    @State private var archiveRead = AppModel.shared.settings.archiveRead
    @State private var lockOn = AppModel.shared.settings.appLock
    @State private var lockAfter = AppModel.shared.settings.appLockMinutes

    var body: some View {
        Form {
            if let error {
                Section { Label(error, systemImage: "exclamationmark.triangle").foregroundStyle(.red) }
            }
            if let preferences {
                Section("Listening") {
                    Toggle(isOn: Binding(get: { preferences.autoArchiveListened }, set: { save(PreferenceChanges(autoArchiveListened: KotlinBoolean(bool: $0), briefing: nil, review: nil, usageMetrics: nil, translationLanguage: nil)) })) {
                        VStack(alignment: .leading) {
                            Text("Archive articles when finished")
                            Text("After the voice reads an article to the end.").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .accessibilityIdentifier("auto-archive")
                }
                briefingSection(preferences.briefing)
                reviewSection(preferences.review)
                Section {
                    Toggle(isOn: Binding(get: { lockOn }, set: { lockOn = $0; app.setLock($0, minutes: lockAfter) })) {
                        VStack(alignment: .leading) {
                            Text("Lock Wallaby")
                            Text(app.canLock || lockOn ? "Ask for Face ID, Touch ID or your passcode to open Wallaby. The app switcher shows no picture of it." : "Set a passcode on this iPhone first.").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                    .disabled(!app.canLock && !lockOn)
                    if lockOn {
                        Picker("Lock", selection: Binding(get: { lockAfter }, set: { lockAfter = $0; app.setLock(true, minutes: $0) })) {
                            ForEach(AppLock.Companion.shared.choices.map { Int(truncating: $0) }, id: \.self) { Text(AppLock.Companion.shared.label(minutes: Int32($0))).tag($0) }
                        }
                    }
                } header: { Text("App lock") }
                Section {
                    Toggle(isOn: Binding(get: { offerCopied }, set: { offerCopied = $0; app.settings.offerCopiedLinks = $0 })) {
                        VStack(alignment: .leading) {
                            Text("Offer to save copied links")
                            Text("When you come back with a new link copied, ask once whether to save it. Wallaby doesn't read what you copied unless you tap Paste.").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                } header: { Text("Saving") }
                Section {
                    Toggle(isOn: Binding(get: { archiveRead }, set: { archiveRead = $0; app.settings.archiveRead = $0 })) {
                        VStack(alignment: .leading) {
                            Text("Archive articles read to the end")
                            Text("Reach the end of an article and it moves to the archive. Either way, Archive and next at the end goes on to the next article in the list.").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                } header: { Text("Reading") }
                Section {
                    NavigationLink(value: Route.feeds) { Text("Sites you follow") }
                } header: {
                    Text("Subscriptions")
                } footer: {
                    Text("RSS and Atom feeds whose new posts arrive in your library. Follow a site from the share menu.")
                }
                Section("Studio") {
                    Picker("Translate into", selection: Binding(get: { preferences.translationLanguage }, set: { save(PreferenceChanges(autoArchiveListened: nil, briefing: nil, review: nil, usageMetrics: nil, translationLanguage: $0)) })) {
                        ForEach(languages, id: \.0) { code, name in Text(name).tag(code) }
                    }
                }
                Section("Privacy") {
                    Toggle(isOn: Binding(get: { preferences.usageMetrics }, set: { save(PreferenceChanges(autoArchiveListened: nil, briefing: nil, review: nil, usageMetrics: KotlinBoolean(bool: $0), translationLanguage: nil)) })) {
                        VStack(alignment: .leading) {
                            Text("Share usage counts with my instance")
                            Text("Minutes listened and features used, never article text. Only your instance’s administrator sees totals.").font(.caption).foregroundStyle(.secondary)
                        }
                    }
                }
            } else if error == nil {
                Section { ProgressView() }
            }
            offlineSection
            Section("About") {
                Button {
                    Task {
                        UIPasteboard.general.string = await AppDiagnostics.shared.report(graph: graph)
                        diagnosticsCopied = true
                    }
                } label: {
                    VStack(alignment: .leading) {
                        Text(diagnosticsCopied ? "Diagnostics copied" : "Copy diagnostics")
                        Text("Versions, changes waiting to be sent, the last crash and recent log lines, to paste into a bug report. No article text, no token.").font(.caption).foregroundStyle(.secondary)
                    }
                }
                .accessibilityIdentifier("copy-diagnostics")
            }
        }
        .navigationTitle("Settings")
        .confirmationDialog("Clear offline data?", isPresented: $confirmClear, titleVisibility: .visible) {
            Button("Clear", role: .destructive) {
                // Changes not yet sent are kept and still go out.
                graph.library.clearKeepingChanges()
                used = graph.store.usedBytes()
                Spotlight.clear()
            }
        } message: {
            Text("Articles and voice saved on this phone are removed. Your library on the instance is not changed.")
        }
        .task {
            used = graph.store.usedBytes()
            do {
                let loaded = try await graph.api.preferences()
                preferences = loaded
                app.settings.briefingTime = loaded.briefing.enabled ? loaded.briefing.time : nil
            } catch {
                self.error = error.message
            }
        }
    }

    private func briefingSection(_ briefing: BriefingSettings) -> some View {
        Section {
            Toggle(isOn: Binding(get: { briefing.enabled }, set: { update(briefing, enabled: $0) })) {
                VStack(alignment: .leading) {
                    Text("Make a briefing each morning")
                    Text("A two-voice audio overview of your recent saves, first in your listen queue. Uses Studio credits.").font(.caption).foregroundStyle(.secondary)
                }
            }
            if briefing.enabled {
                Toggle(isOn: Binding(get: { notifyBriefing }, set: { now in
                    notifyBriefing = now
                    app.settings.briefingNotifications = now
                    if now { BackgroundRefresh.requestNotifications() }
                })) {
                    VStack(alignment: .leading) {
                        Text("Notify me")
                        Text("When it’s ready, or why there isn’t one today.").font(.caption).foregroundStyle(.secondary)
                    }
                }
                Picker("Time", selection: Binding(get: { briefing.time }, set: { update(briefing, time: $0) })) {
                    ForEach(Array(Set(briefingTimes + [briefing.time])).sorted(), id: \.self) { Text($0).tag($0) }
                }
                Picker("Length", selection: Binding(get: { Int(briefing.length) }, set: { update(briefing, length: $0) })) {
                    ForEach([5, 10, 15], id: \.self) { Text("\($0) min").tag($0) }
                }
                Picker("From", selection: Binding(get: { briefing.source.kind == "unread" }, set: { update(briefing, unread: $0) })) {
                    Text("Yesterday’s saves").tag(false)
                    Text("Newest unread").tag(true)
                }
            }
        } header: { Text("Daily briefing") }
    }

    private func reviewSection(_ review: ReviewSettings) -> some View {
        Section {
            Toggle("Today’s review", isOn: Binding(get: { review.enabled }, set: { saveReview(ReviewSettings(enabled: $0, perDay: review.perDay, inBriefing: review.inBriefing)) }))
                .accessibilityIdentifier("review-enabled")
            if review.enabled {
                Picker("Each day", selection: Binding(get: { review.perDay }, set: { saveReview(ReviewSettings(enabled: review.enabled, perDay: $0, inBriefing: review.inBriefing)) })) {
                    ForEach([Int32(3), 5, 10], id: \.self) { Text("\($0) highlights").tag($0) }
                }
                Toggle("In the briefing", isOn: Binding(get: { review.inBriefing }, set: { saveReview(ReviewSettings(enabled: review.enabled, perDay: review.perDay, inBriefing: $0)) }))
            }
        } header: {
            Text("Highlight review")
        } footer: {
            Text("A few of your highlights come back each day at the top of the library, a week after you make them. In the briefing, one or two of them close it, at no extra cost.")
        }
    }

    private func saveReview(_ review: ReviewSettings) {
        save(PreferenceChanges(autoArchiveListened: nil, briefing: nil, review: review, usageMetrics: nil, translationLanguage: nil))
    }

    private var offlineSection: some View {
        Section {
            Toggle(isOn: $offlineEnabled) {
                VStack(alignment: .leading) {
                    Text("Keep articles for offline")
                    Text("In the background: your listen queue, then the newest unread and starred articles, with their voice.").font(.caption).foregroundStyle(.secondary)
                }
            }
            .onChange(of: offlineEnabled) { _, now in
                app.settings.offlineEnabled = now
                if now { saveNow() }
            }
            Picker("Storage limit", selection: $limit) {
                ForEach(AppSettings.offlineLimits, id: \.self) { Text("\($0) MB").tag($0) }
            }
            .onChange(of: limit) { _, now in
                app.settings.offlineLimitMb = now
                graph.store.limitBytes = Int64(now) * 1024 * 1024
                graph.store.evict(keep: [])
                used = graph.store.usedBytes()
            }
            LabeledContent("Using", value: ByteCountFormatter.string(fromByteCount: used, countStyle: .file))
            Button(saving ? "Saving…" : "Save now") { saveNow() }.disabled(saving)
            Button("Clear", role: .destructive) { confirmClear = true }
        } header: { Text("Offline") }
    }

    private func saveNow() {
        saving = true
        _ = graph.prefetch(voice: app.settings.voice ?? NarrationVoice.heart.id, unread: Int32(app.settings.offlineUnread), withVoice: true, fetchVoices: !NetworkCost.shared.isCostly) { _ in
            saving = false
            used = graph.store.usedBytes()
            Spotlight.reindex(graph)
        }
    }

    private func update(_ briefing: BriefingSettings, enabled: Bool? = nil, time: String? = nil, length: Int? = nil, unread: Bool? = nil) {
        let source = unread.map { $0 ? BriefingSource(kind: "unread", tag: nil, limit: KotlinInt(int: 10)) : BriefingSource(kind: "recent", tag: nil, limit: nil) } ?? briefing.source
        let changed = BriefingSettings(
            enabled: enabled ?? briefing.enabled,
            time: time ?? briefing.time,
            timezone: TimeZone.current.identifier,
            source: source,
            length: length.map { Int32($0) } ?? briefing.length
        )
        save(PreferenceChanges(autoArchiveListened: nil, briefing: changed, review: nil, usageMetrics: nil, translationLanguage: nil))
        if enabled == true && app.settings.briefingNotifications { BackgroundRefresh.requestNotifications() }
    }

    private func save(_ changes: PreferenceChanges) {
        Task {
            do {
                let saved = try await graph.api.updatePreferences(changes: changes)
                preferences = saved
                graph.preferencesChanged(preferences: saved)
                // Kept on the phone, so the background refresh can look for the briefing soon after.
                app.settings.briefingTime = saved.briefing.enabled ? saved.briefing.time : nil
                BackgroundRefresh.schedule()
                error = nil
            } catch {
                self.error = error.message
            }
        }
    }
}
