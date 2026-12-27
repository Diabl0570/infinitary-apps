import Foundation

/// A task's browser over the paired connection (docs/task-browser.md, "From a phone"). Each ask is the desktop view's
/// own; nothing here is queued, sent again or kept.
extension ReadOnlySession: PhoneBrowserLink {
    public var showsBrowsers: Bool { homePacesBrowsers }
    public var homeName: String { mac.name }
    /// The one page of a task's browser on this phone, which the record's tab and the full screen both show.
    public func browserPage(_ task: String, gate: PhoneBrowserGate) -> PhoneBrowserPage {
        if let page = browserPages.object(forKey: task as NSString) { return page }
        let page = PhoneBrowserPage(taskID: task, link: self, gate: gate)
        browserPages.setObject(page, forKey: task as NSString)
        return page
    }
    public func browserDetail(_ task: String) async throws -> PhoneJSON { try await request(.detail, args: [task], as: PhoneJSON.self) }
    public func watchBrowser(_ task: String, everyMs: Int, still: Bool) async throws {
        _ = try await request(.browserWatch, args: [task, ["everyMs": everyMs, "still": still]], as: PhoneJSON.self)
    }
    public func unwatchBrowser(_ task: String) async throws { _ = try await request(.browserUnwatch, args: [task], as: PhoneJSON.self) }
    public func sizeBrowser(_ task: String, _ room: (width: Int, height: Int)?) async throws {
        _ = try await request(.browserSize, args: [task, room.map { ["width": $0.width, "height": $0.height] } ?? NSNull()], as: PhoneJSON.self)
    }
    /// A page may take its time over an input, which is never a computer that stopped answering.
    public func sendToBrowser(_ task: String, _ input: [String: Any]) async throws -> PhoneJSON {
        try await request(.browserInput, args: [task, input], as: PhoneJSON.self, waits: false)
    }
    /// A take waits for the crewmate's running action, up to half a minute.
    public func takeBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle) async throws -> PhoneJSON {
        try await request(.browserTake, args: [task, handle.payload], as: PhoneJSON.self, waits: false)
    }
    public func returnBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, _ answer: [String: Any]) async throws -> PhoneJSON {
        try await request(.browserReturn, args: answer.isEmpty ? [task, handle.payload] : [task, handle.payload, answer], as: PhoneJSON.self, waits: false)
    }
    public func answerBrowser(_ task: String, _ handle: PhoneBrowserFact.Handle, ask: Int, _ answer: String) async throws -> PhoneJSON {
        try await request(.browserAsk, args: [task, handle.payload, ask, answer], as: PhoneJSON.self, waits: false)
    }
    public func stopBrowser(_ task: String) async throws -> PhoneJSON { try await request(.browserStop, args: [task], as: PhoneJSON.self, waits: false) }
    public func reopenBrowser(_ task: String) async throws -> PhoneJSON { try await request(.browserReopen, args: [task], as: PhoneJSON.self, waits: false) }

    /// A request card's open-browser press: it takes control on the computer and leaves the card up until Return
    /// control, so it shows no choice made. The gate runs first, since the press is the take.
    /// Answers the task whose page to show, or nil when that browser was gone and the press answered the card instead.
    public func pressOpenBrowser(_ args: [PhoneJSON], gate: PhoneBrowserGate) async throws -> String? {
        let answer = try await gate.pass { try await self.ask(.act, args) }
        if let refusal = answer["refusal"].text { throw PhoneRequestError(refusal) }
        return answer["effect"]["target"].text == "browser" ? answer["effect"]["browser"]["taskId"].text : nil
    }
}
