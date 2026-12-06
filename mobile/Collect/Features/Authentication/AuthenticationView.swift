import NativeShell
import SwiftUI

struct SignInScreen: View {
  @Environment(LibraryStore.self) private var store
  @State private var failed = false

  var body: some View {
    if failed { AuthenticationView() }
    else { SignInSurface(store: store, failed: $failed) }
  }
}

private struct SignInSurface: UIViewRepresentable {
  let store: LibraryStore
  @Binding var failed: Bool

  final class Coordinator { var submitting = false }
  func makeCoordinator() -> Coordinator { Coordinator() }

  func makeUIView(context: Context) -> NshAppView {
    let view = NshAppView()
    let coordinator = context.coordinator
    view.onError = { _ in Task { @MainActor in failed = true } }
    view.handle("sessionState") { _ in false }
    view.handle("authenticate") { data in
      guard store.session == nil, !coordinator.submitting,
        let fields = data as? [String: String],
        let email = fields["email"]?.trimmingCharacters(in: .whitespacesAndNewlines), !email.isEmpty,
        let password = fields["password"], !password.isEmpty,
        let mode = fields["mode"], ["login", "register"].contains(mode)
      else { throw APIError(status: 400, message: "请填写账号信息") }
      let name = fields["name"]?.trimmingCharacters(in: .whitespacesAndNewlines)
      guard mode == "login" || name?.isEmpty == false else { throw APIError(status: 400, message: "请填写名字") }
      coordinator.submitting = true
      defer { coordinator.submitting = false }
      await store.authenticate(email: email, password: password, name: mode == "register" ? name : nil)
      guard store.session != nil else { throw APIError(status: 400, message: store.error ?? "无法登录") }
      return true
    }
    do { try loadReaderBundle(into: view) }
    catch { Task { @MainActor in failed = true } }
    return view
  }

  func updateUIView(_ view: NshAppView, context: Context) {}
}

struct AuthenticationView: View {
  @Environment(LibraryStore.self) private var store
  private enum Field { case name, email, password }
  @FocusState private var focused: Field?
  @State private var email = ""
  @State private var password = ""
  @State private var name = ""
  @State private var registering = false
  @State private var busy = false

  var body: some View {
    NavigationStack {
      Form {
        Section {
          Text("Collect").font(.largeTitle.bold())
          Text("留一点时间，认真阅读。").foregroundStyle(.secondary)
        }.listRowBackground(Color("ReaderBackground"))
        Section {
          if registering {
            TextField("名字", text: $name).textContentType(.name).focused($focused, equals: .name)
          }
          TextField("邮箱", text: $email).textContentType(.emailAddress).keyboardType(.emailAddress)
            .focused($focused, equals: .email).textInputAutocapitalization(.never)
            .autocorrectionDisabled()
          SecureField("密码", text: $password).textContentType(registering ? .newPassword : .password)
            .focused($focused, equals: .password)
          Button(registering ? "创建账号" : "登录", action: submit)
            .disabled(busy || email.isEmpty || password.isEmpty || (registering && name.isEmpty))
          if busy { ProgressView("正在连接…") }
        }
        if let error = store.error {
          Text(error).foregroundStyle(.red).accessibilityLabel("错误，\(error)")
        }
        Button(registering ? "已有账号，登录" : "创建新账号") { registering.toggle() }
      }
      .scrollContentBackground(.hidden)
      .background(Color("ReaderBackground"))
    }
  }
  private func submit() {
    focused = nil
    busy = true
    Task {
      await store.authenticate(
        email: email.trimmingCharacters(in: .whitespaces), password: password,
        name: registering ? name : nil)
      busy = false
    }
  }
}
