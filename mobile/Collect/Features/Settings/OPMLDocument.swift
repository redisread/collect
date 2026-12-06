import SwiftUI
import UniformTypeIdentifiers

struct OPMLDocument: FileDocument {
  static var readableContentTypes: [UTType] { [.xml, .data] }
  var data: Data
  init(data: Data = Data()) { self.data = data }
  init(configuration: ReadConfiguration) throws {
    data = configuration.file.regularFileContents ?? Data()
  }
  func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
    FileWrapper(regularFileWithContents: data)
  }
}

@MainActor @Observable
final class ReaderFilePicker {
  var importing = false
  var exporting = false
  var document = OPMLDocument()
  @ObservationIgnored private var reading: CheckedContinuation<Data, any Error>?
  @ObservationIgnored private var writing: CheckedContinuation<Void, any Error>?

  func read() async throws -> Data {
    guard reading == nil, writing == nil else { throw CocoaError(.userCancelled) }
    return try await withCheckedThrowingContinuation { continuation in
      reading = continuation
      importing = true
    }
  }

  func finishImport(_ result: Result<URL, any Error>) {
    guard let continuation = reading else { return }
    reading = nil
    continuation.resume(with: Result {
      let url = try result.get()
      let access = url.startAccessingSecurityScopedResource()
      defer { if access { url.stopAccessingSecurityScopedResource() } }
      let limit = 2 * 1024 * 1024
      guard let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= limit else {
        throw CocoaError(.fileReadTooLarge)
      }
      let data = try Data(contentsOf: url)
      guard data.count <= limit else { throw CocoaError(.fileReadTooLarge) }
      return data
    })
  }

  func write(_ data: Data) async throws {
    guard reading == nil, writing == nil else { throw CocoaError(.userCancelled) }
    document = OPMLDocument(data: data)
    try await withCheckedThrowingContinuation { continuation in
      writing = continuation
      exporting = true
    }
  }

  func finishExport(_ result: Result<URL, any Error>) {
    writing?.resume(with: result.map { _ in () })
    writing = nil
    document = OPMLDocument()
  }

  func cancel() {
    finishImport(.failure(CancellationError()))
    finishExport(.failure(CancellationError()))
  }
}
