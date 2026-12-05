import BackgroundTasks
import Network
import SwiftData
import SwiftUI

@main
struct CollectApp: App {
  @AppStorage("appearance") private var appearance = "system"
  @State private var store: LibraryStore?
  @State private var startupError: String?

  init() {
    do {
      BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: "com.example.collect.refresh")
      if UserDefaults.standard.string(forKey: "appearance") == nil {
        let existed = FileManager.default.fileExists(
          atPath: URL.applicationSupportDirectory.appendingPathComponent("default.store").path)
        UserDefaults.standard.set(existed ? "dark" : "system", forKey: "appearance")
      }
      let schema = Schema(versionedSchema: CollectSchema.self)
      let preview = ProcessInfo.processInfo.arguments.contains("--ui-testing")
      let container = try ModelContainer(
        for: schema, configurations: ModelConfiguration(isStoredInMemoryOnly: preview))
      guard let value = Bundle.main.object(forInfoDictionaryKey: "CollectAPIURL") as? String,
        let url = URL(string: value), Self.validServiceURL(url)
      else {
        throw APIError(status: 0, message: "应用的服务地址配置无效")
      }
      let library: LibraryStore
      #if DEBUG
        if preview {
          library = LibraryStore(
            container: container,
            api: APIClient(
              baseURL: url,
              transport: PreviewTransport(
                progress: ProcessInfo.processInfo.arguments.contains("--resume-reading") ? 100 : 0)),
            restoreSession: false)
          library.session = SavedSession(
            token: "local-preview",
            account: Account(id: "preview", name: "阅读者", email: "preview@example.invalid"))
        } else {
          library = LibraryStore(container: container, api: APIClient(baseURL: url))
        }
      #else
        library = LibraryStore(container: container, api: APIClient(baseURL: url))
      #endif
      _store = State(initialValue: library)
      _startupError = State(initialValue: nil)
    } catch {
      _store = State(initialValue: nil)
      _startupError = State(initialValue: error.localizedDescription)
    }
  }

  private static func validServiceURL(_ url: URL) -> Bool {
    #if DEBUG && targetEnvironment(simulator)
      if url.scheme == "http", ["localhost", "127.0.0.1", "::1"].contains(url.host ?? "") { return true }
    #endif
    return url.scheme == "https"
  }

  var body: some Scene {
    WindowGroup {
      Group {
        if let store {
          Group {
            if let owner = store.session?.account.id { NshReaderScreen(owner: owner).id(owner) } else { AuthenticationView() }
          }
          .environment(store)
          .task {
            for await path in NWPathMonitor() {
              if Task.isCancelled { break }
              if path.status == .satisfied { await store.networkAvailable() }
            }
          }
          .task(id: store.session?.account.id) {
            await BackgroundDownloads.shared.restore()
            await store.refreshOnLaunch()
          }
        } else {
          ContentUnavailableView(
            "无法打开本地资料", systemImage: "externaldrive.badge.exclamationmark",
            description: Text(startupError ?? "请重新启动应用后重试"))
        }
      }
      .preferredColorScheme(appearance == "system" ? nil : appearance == "light" ? .light : .dark)
      .tint(.orange)
    }
    .backgroundTask(.urlSession(BackgroundDownloads.identifier)) {
      await BackgroundDownloads.shared.handleBackgroundEvents()
    }
  }
}
