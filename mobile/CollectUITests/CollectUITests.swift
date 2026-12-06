import XCTest

final class CollectUITests: XCTestCase {
  @MainActor private func preview(_ args: [String] = []) -> XCUIApplication {
    let app = XCUIApplication()
    app.launchArguments = ["--ui-testing"] + args
    app.launch()
    XCTAssertTrue(app.buttons["给阅读留一点时间"].waitForExistence(timeout: 15))
    return app
  }

  @MainActor private func tap(_ name: String, in app: XCUIApplication) {
    let button = app.buttons[name]
    let toolbar = app.scrollViews["reader-toolbar"]
    let inToolbar = toolbar.exists && ["提取正文", "打开原文", "标为未读", "标为已读", "返回列表"].contains(name)
    if inToolbar {
      if !button.exists || !button.isHittable {
        toolbar.swipeDown()
        for _ in 0..<4 where !button.exists || !button.isHittable { toolbar.swipeUp() }
      }
    }
    guard button.waitForExistence(timeout: 8) else {
      XCTFail("Missing button: " + name + "\n" + app.debugDescription)
      return
    }
    // NSH can expose a visible virtual control without an XCTest hit point.
    // Exercise the actual touchscreen path using its reported screen bounds.
    let center = CGPoint(x: button.frame.midX, y: button.frame.midY)
    if !button.isHittable, !button.frame.isEmpty, app.frame.contains(button.frame),
      !inToolbar || toolbar.frame.contains(center)
    {
      let origin = app.coordinate(withNormalizedOffset: .zero)
      origin.withOffset(
        CGVector(dx: button.frame.midX - app.frame.minX, dy: button.frame.midY - app.frame.minY)
      ).tap()
      return
    }
    for _ in 0..<5 where !button.isHittable {
      let scroll = app.scrollViews.firstMatch
      if !scroll.exists { break }
      if button.frame.midY < app.frame.midY { scroll.swipeDown() } else { scroll.swipeUp() }
    }
    button.tap()
  }

  @MainActor private func fill(_ name: String, _ value: String, in app: XCUIApplication) {
    let field = app.textFields[name]
    XCTAssertTrue(field.waitForExistence(timeout: 8), name)
    field.tap()
    field.typeText(value + "\n")
  }

  @MainActor func testOfflineRoundTrip() async throws {
    try XCTSkipUnless(
      ProcessInfo.processInfo.environment["COLLECT_OFFLINE_FIXTURE"] == "1",
      "Run mobile/scripts/test-offline.sh with a fresh simulator.")
    func control(_ route: String, method: String = "GET") async throws -> [String: Any] {
      var request = URLRequest(url: URL(string: "http://127.0.0.1:18685/" + route)!)
      request.httpMethod = method
      let (data, response) = try await URLSession.shared.data(for: request)
      XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
      return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }
    let fixture = try await control("fixture")
    let app = XCUIApplication()
    app.launch()
    let email = app.textFields["邮箱"]
    XCTAssertTrue(email.waitForExistence(timeout: 10))
    email.tap()
    email.typeText(try XCTUnwrap(fixture["email"] as? String))
    app.secureTextFields["密码"].tap()
    app.secureTextFields["密码"].typeText(try XCTUnwrap(fixture["password"] as? String))
    app.buttons["登录"].tap()
    let article = app.buttons["Offline reader fixture"]
    XCTAssertTrue(article.waitForExistence(timeout: 20), app.debugDescription)
    // Password AutoFill can present its save sheet after the library is visible.
    // Dismiss it before driving the reader with this disposable fixture account.
    let later = app.sheets.buttons.matching(
      NSPredicate(format: "label IN %@", ["以后", "稍后", "Not Now", "Later"])
    ).firstMatch
    if later.waitForExistence(timeout: 20) {
      later.tap()
      // The system can retain the accessibility element after dismissing the sheet.
      _ = later.waitForNonExistence(timeout: 10)
    }
    article.tap()
    let favorite = app.buttons["收藏"]
    if !favorite.waitForExistence(timeout: 5), article.exists && article.isHittable {
      article.tap()
    }
    XCTAssertTrue(favorite.waitForExistence(timeout: 10), app.debugDescription)
    let id = try XCTUnwrap(fixture["id"] as? String)
    var cache = try await control("cache")
    for _ in 0..<60 where cache["imageCached"] as? Bool != true {
      try await Task.sleep(for: .milliseconds(500))
      cache = try await control("cache")
    }
    XCTAssertEqual(cache["imageCached"] as? Bool, true)
    XCTAssertEqual(cache["widgetArticle"] as? String, id)
    tap("更多阅读操作", in: app)
    tap("标注（1）", in: app)
    XCTAssertTrue(app.staticTexts["Fixture note"].waitForExistence(timeout: 5))
    tap("删除标注", in: app)
    XCTAssertTrue(app.buttons["收起标注（0）"].waitForExistence(timeout: 5))
    tap("返回列表", in: app)
    tap("管理订阅", in: app)
    tap("文件夹", in: app)
    fill("新文件夹名称", "Archive", in: app)
    tap("创建文件夹", in: app)
    tap("阅读 Archive", in: app)
    tap("管理订阅", in: app)
    tap("选择 Fixture", in: app)
    tap("Archive", in: app)
    tap("移入目标文件夹", in: app)
    XCTAssertTrue(
      app.staticTexts["Archive · https://example.test/feed"].waitForExistence(timeout: 5))
    let moved = try await control("management")
    XCTAssertEqual(moved["folder"] as? String, "Archive")
    XCTAssertEqual(moved["notes"] as? Int, 0)
    tap("返回阅读器", in: app)
    tap("全部", in: app)
    tap("Offline reader fixture", in: app)
    _ = try await control("offline", method: "POST")
    favorite.tap()
    XCTAssertTrue(app.buttons["取消收藏"].waitForExistence(timeout: 5))
    let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
    start.press(
      forDuration: 0.15,
      thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)))
    let progress = app.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "[1-9][0-9]*%"))
      .firstMatch
    XCTAssertTrue(progress.waitForExistence(timeout: 5), app.debugDescription)
    let expected = try XCTUnwrap(Int(progress.label.dropLast()))
    let before = try await control("article")
    XCTAssertEqual(before["isStarred"] as? Bool, false)
    XCTAssertEqual(before["readingProgress"] as? Int ?? 0, 0)
    app.terminate()
    app.launch()
    let saved = app.buttons["★ Offline reader fixture"]
    XCTAssertTrue(saved.waitForExistence(timeout: 10), app.debugDescription)
    app.open(URL(string: "collect://article/\(id)")!)
    XCTAssertTrue(app.staticTexts["\(expected)%"].waitForExistence(timeout: 10))
    XCTAssertTrue(app.buttons["取消收藏"].exists)
    tap("返回列表", in: app)
    tap("管理订阅", in: app)
    tap("选择 Fixture", in: app)
    tap("退订所选", in: app)
    _ = try await control("online", method: "POST")
    let pending = try await control("article")
    XCTAssertEqual(pending["isStarred"] as? Bool, false)
    XCTAssertEqual(pending["readingProgress"] as? Int ?? 0, 0)
    tap("确认退订", in: app)
    tap("返回阅读器", in: app)
    tap("我的收藏", in: app)
    tap("★ Offline reader fixture", in: app)
    XCTAssertTrue(app.staticTexts["\(expected)%"].waitForExistence(timeout: 5))
    let removed = try await control("management")
    XCTAssertEqual(removed["active"] as? Bool, false)
    let retained = try await control("article")
    XCTAssertEqual(retained["isStarred"] as? Bool, true)
    XCTAssertEqual(retained["readingProgress"] as? Int, expected)
    XCTAssertEqual(retained["hasBody"] as? Bool, true)

    tap("返回列表", in: app)
    tap("设置", in: app)
    tap("退出登录", in: app)
    tap("确认退出", in: app)
    tap("创建新账号", in: app)
    let newEmail = "reader-\(UUID().uuidString.lowercased())@example.test"
    fill("名字", "Second Reader", in: app)
    fill("邮箱", newEmail, in: app)
    let newPassword = app.secureTextFields["密码"]
    XCTAssertTrue(newPassword.waitForExistence(timeout: 8))
    newPassword.tap()
    newPassword.typeText("r")
    let suggestion = app.buttons["GenerateStrongPasswordButton"]
    if suggestion.waitForExistence(timeout: 3) {
      app.buttons["xmark"].tap()
    }
    newPassword.tap()
    newPassword.typeText(UUID().uuidString)
    tap("创建账号", in: app)
    XCTAssertTrue(app.staticTexts["暂无文章"].waitForExistence(timeout: 15))
    XCTAssertFalse(app.buttons["★ Offline reader fixture"].exists)
    if later.waitForExistence(timeout: 3) { later.tap() }
    tap("设置", in: app)
    XCTAssertTrue(app.staticTexts[newEmail].waitForExistence(timeout: 5))
  }

  @MainActor func testSharedReader() {
    let app = XCUIApplication()
    app.launchArguments = ["--ui-testing"]
    app.launch()
    let article = app.buttons["给阅读留一点时间"]
    XCTAssertTrue(article.waitForExistence(timeout: 15), app.debugDescription)
    article.tap()
    let favorite = app.buttons["收藏"]
    XCTAssertTrue(favorite.waitForExistence(timeout: 10), app.debugDescription)
    favorite.tap()
    XCTAssertTrue(app.buttons["取消收藏"].waitForExistence(timeout: 5))
    app.buttons["返回列表"].tap()
    XCTAssertTrue(app.buttons["★ 给阅读留一点时间"].waitForExistence(timeout: 5))
  }

  @MainActor func testReaderActionsLight() { verifyReaderActions(["-appearance", "light"]) }
  @MainActor func testReaderActionsDark() { verifyReaderActions(["-appearance", "dark"]) }
  @MainActor func testReaderActionsLargeText() {
    verifyReaderActions([
      "-appearance", "light", "-UIPreferredContentSizeCategoryName",
      "UICTContentSizeCategoryAccessibilityXXXL",
    ])
  }

  @MainActor private func verifyReaderActions(_ args: [String]) {
    let app = preview(args)
    tap("给阅读留一点时间", in: app)
    tap("更多阅读操作", in: app)
    XCTAssertTrue(app.buttons["分享"].isHittable)
    XCTAssertTrue(app.buttons["打开原文"].exists)
    tap("双语阅读", in: app)
    tap("只看译文", in: app)
    tap("双语对照", in: app)
    tap("查看原文", in: app)
    tap("返回列表", in: app)
    tap("给阅读留一点时间", in: app)
    tap("更多阅读操作", in: app)
    XCTAssertTrue(app.buttons["只看译文"].exists)
    tap("提取正文", in: app)
    XCTAssertTrue(app.buttons["双语阅读"].waitForExistence(timeout: 5))
    let cleared = XCTNSPredicateExpectation(
      predicate: NSPredicate(format: "exists == false"), object: app.buttons["只看译文"])
    XCTAssertEqual(XCTWaiter.wait(for: [cleared], timeout: 5), .completed)
    tap("双语阅读", in: app)
    tap("只看译文", in: app)
    tap("收起阅读操作", in: app)
    let freshTranslation = app.descendants(matching: .any).matching(
      NSPredicate(format: "label CONTAINS %@", "新提取正文的译文")
    ).firstMatch
    XCTAssertTrue(freshTranslation.waitForExistence(timeout: 5), app.debugDescription)
    XCTAssertFalse(
      app.descendants(matching: .any).matching(
        NSPredicate(format: "label CONTAINS %@", "Extracted fixture body")
      ).firstMatch.exists)
    tap("标为未读", in: app)
    XCTAssertTrue(app.buttons["标为已读"].waitForExistence(timeout: 5))
  }

  @MainActor func testManagementSearchMoveAndUnsubscribe() {
    let app = preview()
    tap("管理订阅", in: app)
    fill("搜索订阅名称或地址", "example.com/rss", in: app)
    tap("选择 阅读笔记", in: app)
    XCTAssertFalse(app.buttons["选择 目录订阅"].exists)
    tap("测试目录", in: app)
    tap("移入目标文件夹", in: app)
    XCTAssertTrue(app.staticTexts["测试目录 · https://example.com/rss"].waitForExistence(timeout: 5))
    tap("退订所选", in: app)
    tap("取消退订", in: app)
    tap("退订所选", in: app)
    tap("确认退订", in: app)
    tap("返回阅读器", in: app)
    XCTAssertFalse(app.buttons["给阅读留一点时间"].exists)
  }

  @MainActor func testAddSubscriptionIntoFolder() {
    let app = preview()
    tap("管理订阅", in: app)
    fill("订阅地址", "https://example.com/new.xml", in: app)
    tap("测试目录", in: app)
    tap("添加订阅", in: app)
    XCTAssertTrue(app.buttons["选择 新订阅"].waitForExistence(timeout: 8))
    XCTAssertTrue(app.staticTexts["测试目录 · https://example.com/new.xml"].exists)
  }

  @MainActor func testCreateRenameAndReorderFolders() {
    let app = preview()
    tap("管理订阅", in: app)
    tap("文件夹", in: app)
    fill("新文件夹名称", "Archive", in: app)
    tap("创建文件夹", in: app)
    tap("重命名 Archive", in: app)
    fill("文件夹名称", "2", in: app)
    tap("保存文件夹名称", in: app)
    tap("上移 Archive2", in: app)
    XCTAssertLessThan(app.buttons["阅读 Archive2"].frame.midY, app.buttons["阅读 测试目录"].frame.midY)
    tap("删除 Archive2", in: app)
    tap("确认删除文件夹", in: app)
    tap("返回阅读器", in: app)
    tap("管理订阅", in: app)
    tap("文件夹", in: app)
    XCTAssertFalse(app.buttons["阅读 Archive2"].exists)
  }

  @MainActor func testFolderAndFeedNavigation() {
    let app = preview()
    tap("管理订阅", in: app)
    tap("文件夹", in: app)
    tap("阅读 测试目录", in: app)
    XCTAssertTrue(app.buttons["目录中的文章"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["给阅读留一点时间"].exists)
    tap("管理订阅", in: app)
    tap("阅读 阅读笔记", in: app)
    XCTAssertTrue(app.buttons["给阅读留一点时间"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["目录中的文章"].exists)
  }

  @MainActor func testLightAppearanceAndBulkRead() {
    let app = preview(["-appearance", "light"])
    tap("管理订阅", in: app)
    tap("全部标为已读 阅读笔记", in: app)
    tap("返回阅读器", in: app)
    tap("未读", in: app)
    XCTAssertTrue(app.staticTexts["暂无文章"].waitForExistence(timeout: 5))
  }

  @MainActor func testRestoresReadingProgress() {
    let app = preview(["--resume-reading"])
    tap("管理订阅", in: app)
    tap("文件夹", in: app)
    tap("阅读未分类", in: app)
    XCTAssertFalse(app.buttons["目录中的文章"].exists)
    tap("搜索文章", in: app)
    fill("搜索标题、摘要或缓存正文", "阅读终点", in: app)
    tap("隐藏已读", in: app)
    tap("给阅读留一点时间", in: app)
    XCTAssertTrue(app.staticTexts["100%"].waitForExistence(timeout: 5))
  }

  @MainActor func testNextArticleUsesSourceOrderAndReturnsToList() {
    let app = preview()
    tap("给阅读留一点时间", in: app)
    tap("下一篇", in: app)
    XCTAssertTrue(app.staticTexts["目录中的文章"].waitForExistence(timeout: 5))
    XCTAssertFalse(app.buttons["下一篇"].exists)
    tap("返回列表", in: app)
    XCTAssertTrue(app.buttons["给阅读留一点时间"].exists)
    XCTAssertTrue(app.buttons["目录中的文章"].exists)
  }

  @MainActor func testReaderSettingsSurviveFilePickerCancellation() {
    let app = preview()
    tap("设置", in: app)
    tap("个人资料", in: app)
    XCTAssertTrue(app.textFields["显示名称"].waitForExistence(timeout: 5))
    tap("返回设置", in: app)
    tap("文章保存期限", in: app)
    let retentionNotice = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "从首次采集起计算")).firstMatch
    XCTAssertTrue(retentionNotice.waitForExistence(timeout: 5))
    tap("返回设置", in: app)
    tap("导入 OPML", in: app)
    let cancel = app.buttons.matching(NSPredicate(format: "label IN %@", ["Cancel", "取消"])).firstMatch
    XCTAssertTrue(cancel.waitForExistence(timeout: 8), app.debugDescription)
    cancel.tap()
    tap("返回阅读器", in: app)
    XCTAssertTrue(app.buttons["给阅读留一点时间"].waitForExistence(timeout: 5))
  }

  @MainActor func testAppearanceAndSortSettings() {
    let app = preview()
    tap("设置", in: app)
    XCTAssertTrue(app.buttons["个人资料"].waitForExistence(timeout: 5))
    XCTAssertTrue(app.buttons["文章保存期限"].exists)
    let dark = app.buttons["appearance-dark"]
    XCTAssertTrue(dark.waitForExistence(timeout: 5))
    dark.tap()
    XCTAssertTrue(dark.waitForExistence(timeout: 5))
    XCTAssertTrue(dark.isSelected)
    app.buttons["appearance-system"].tap()
    XCTAssertTrue(app.buttons["appearance-system"].isSelected)
    app.buttons.matching(NSPredicate(format: "label CONTAINS %@", "文章排序")).firstMatch.tap()
    app.buttons["最早发布优先"].tap()
    XCTAssertTrue(app.buttons["文章排序, 最早发布优先"].waitForExistence(timeout: 5))
    let capture = XCTAttachment(screenshot: app.screenshot())
    capture.name = "Appearance and global sort"
    capture.lifetime = .keepAlways
    add(capture)
  }
}
