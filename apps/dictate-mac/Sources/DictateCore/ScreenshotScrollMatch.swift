import Foundation

// Scrolling capture's matching (docs/PLAN-screenshots.md R21): how far a page moved between two
// frames of the same area. Works on small grids of brightness, with no AppKit or CoreGraphics, so
// it runs anywhere; `ScreenshotScrollStitcher.swift` makes the grids and joins the pictures.

/// A frame as brightness: one row per pixel row, one column per 8 pixels across. Full height keeps
/// the offset exact to the pixel.
public struct ScrollFrame: Equatable, Sendable {
    public static let block = 8

    public let rows: Int
    public let columns: Int
    /// Row by row from the top.
    public let cells: [UInt8]

    public init?(rows: Int, columns: Int, cells: [UInt8]) {
        guard rows > 1, columns > 0, cells.count == rows * columns else { return nil }
        self.rows = rows
        self.columns = columns
        self.cells = cells
    }

    /// Averages each block of 8 pixels across; a narrower remainder joins the last block.
    public init?(gray: [UInt8], width: Int, height: Int) {
        guard width > 0, height > 1, gray.count == width * height else { return nil }
        let columns = max(1, width / Self.block)
        var cells = [UInt8](repeating: 0, count: columns * height)
        gray.withUnsafeBufferPointer { pixels in
            cells.withUnsafeMutableBufferPointer { out in
                for y in 0..<height {
                    for column in 0..<columns {
                        let from = column * Self.block
                        let to = column == columns - 1 ? width : from + Self.block
                        var sum = 0
                        for x in from..<to { sum += Int(pixels[y * width + x]) }
                        out[y * columns + column] = UInt8(sum / (to - from))
                    }
                }
            }
        }
        self.init(rows: height, columns: columns, cells: cells)
    }
}

public enum ScrollMatch: Equatable, Sendable {
    /// Nothing moved (a blinking cursor doesn't count).
    case still
    /// The page moved up by `rows`. The bottom `fixedBottom` rows didn't move with it: a toolbar
    /// or a footer that stays put (or just empty space that looks the same).
    case moved(rows: Int, fixedBottom: Int)
    /// Something changed, but the two frames don't line up.
    case lost
}

public enum ScrollMatcher {
    /// Brightness this close is the same.
    static let same = 10
    /// A jump this big from the row above is an edge: text, a line, a picture's rim.
    static let edge = 20
    /// The share of moved edges that must line up.
    static let needed = 0.6
    /// Offsets scoring this close to the best are rivals (a table whose rows look alike).
    static let rival = 0.05
    static let maxSamples = 4000

    /// How far the page scrolled down from `previous` to `current`. Only edges that changed in
    /// place are compared, so headers, sidebars and empty space, which look the same at every
    /// offset, have no say. A repeating pattern fits at several offsets: the one nearest
    /// `expected` wins, or the smallest without one.
    public static func match(_ previous: ScrollFrame, _ current: ScrollFrame, expected: Int? = nil) -> ScrollMatch {
        guard previous.rows == current.rows, previous.columns == current.columns else { return .lost }
        let rows = current.rows, columns = current.columns
        return previous.cells.withUnsafeBufferPointer { old in
            current.cells.withUnsafeBufferPointer { new in
                var edges = 0
                var oldEdges = 0, oldChanged = 0
                var moved: [Int] = []
                var changes: [Int] = []
                for index in columns..<(rows * columns) {
                    let changed = abs(Int(new[index]) - Int(old[index])) > same
                    if changed { changes.append(index) }
                    if abs(Int(new[index]) - Int(new[index - columns])) > edge {
                        edges += 1
                        if changed { moved.append(index) }
                    }
                    if abs(Int(old[index]) - Int(old[index - columns])) > edge {
                        oldEdges += 1
                        if changed { oldChanged += 1 }
                    }
                }
                // Fewer than this is a cursor or a clock, or rows that landed exactly on rows that
                // look alike, which nothing here could tell apart.
                let few = max(6, max(edges, oldEdges) / 20)
                if moved.count < few { return onlyPartly(oldChanged, of: oldEdges) ? .still : .lost }

                // What stayed put at the bottom, first: rows hidden under a footer can't match.
                var fixed = 0
                // All of a row but its right end, where a scroll bar moves.
                let judged = columns - min(3, columns / 8)
                while fixed < rows / 2 {
                    let start = (rows - 1 - fixed) * columns
                    if (start..<(start + judged)).contains(where: { abs(Int(new[$0]) - Int(old[$0])) > same }) { break }
                    fixed += 1
                }
                let shown = rows - fixed

                let total = moved.count
                if total > maxSamples {
                    let stride = total / maxSamples + 1
                    moved = Swift.stride(from: 0, to: total, by: stride).map { moved[$0] }
                }
                let background = mostCommon(new)
                // Something that stayed put over the page (a floating button) hides what is under it.
                func stayed(_ index: Int) -> Bool {
                    abs(Int(new[index]) - Int(old[index])) <= same && abs(Int(new[index]) - background) > same
                }
                // Its rim fills only part of a block, so the blocks beside it count too.
                func covered(_ index: Int) -> Bool {
                    stayed(index) || (index > 0 && stayed(index - 1)) || (index + 1 < rows * columns && stayed(index + 1))
                }
                let enough = max(6, moved.count / 12)
                /// The share of these moved edges found `offset` rows further down the old frame
                /// (up, when negative). Nil when too few can be compared.
                func score(_ range: Range<Int>, _ offset: Int) -> Double? {
                    var hits = 0, compared = 0
                    for i in range {
                        let source = moved[i] + offset * columns
                        if abs(Int(new[moved[i]]) - Int(old[source])) <= same {
                            hits += 1
                            compared += 1
                        } else if !covered(source) {
                            compared += 1
                        }
                    }
                    return compared >= enough ? Double(hits) / Double(compared) : nil
                }
                var scores: [(rows: Int, score: Double)] = []
                var best = 0.0, bestUp = 0.0
                // Rows past the end of the old frame are new; the list is in row order.
                var end = moved.count, start = 0
                for offset in 1..<max(2, shown - max(8, rows / 10)) {
                    while end > 0, moved[end - 1] >= (shown - offset) * columns { end -= 1 }
                    while start < moved.count, moved[start] < offset * columns { start += 1 }
                    if let up = score(start..<moved.count, -offset) { bestUp = max(bestUp, up) }
                    guard let down = score(0..<end, offset) else { continue }
                    if down >= needed { scores.append((offset, down)) }
                    best = max(best, down)
                }
                // One rival for each peak, not its neighbours a pixel away.
                let peaks = scores.filter { $0.score >= best - rival }.filter { one in
                    !scores.contains { abs($0.rows - one.rows) <= 2 && ($0.score, -$0.rows) > (one.score, -one.rows) }
                }
                guard var pick = expected.map({ wanted in peaks.min { abs($0.rows - wanted) < abs($1.rows - wanted) } }) ?? peaks.first else {
                    // Most of the picture stayed put and only a part changed: an animation, not a scroll.
                    return onlyPartly(total, of: edges) ? .still : .lost
                }
                // Scrolled back up, which a chance match further down mustn't hide.
                if bestUp > best + 0.02 { return .lost }
                // Rows that look alike differ in a few details (a number in a column). Rivals are
                // judged only where they disagree, on everything that changed.
                for other in peaks where other.rows != pick.rows {
                    let limit = (shown - max(pick.rows, other.rows)) * columns
                    var forPick = 0, forOther = 0
                    for index in changes {
                        if index >= limit { break }
                        let value = Int(new[index])
                        let pickSource = index + pick.rows * columns, otherSource = index + other.rows * columns
                        if covered(pickSource) || covered(otherSource) { continue }
                        let pickHits = abs(value - Int(old[pickSource])) <= same
                        let otherHits = abs(value - Int(old[otherSource])) <= same
                        if pickHits, !otherHits { forPick += 1 }
                        if otherHits, !pickHits { forOther += 1 }
                    }
                    if forOther > forPick * 2 + 3 { pick = other }
                }

                return .moved(rows: pick.rows, fixedBottom: min(fixed, rows - pick.rows))
            }
        }
    }

    /// Little enough changed that it is an animation on a page that stayed where it was.
    private static func onlyPartly(_ changed: Int, of edges: Int) -> Bool {
        changed < 6 || Double(changed) < 0.4 * Double(edges)
    }

    private static func mostCommon(_ cells: UnsafeBufferPointer<UInt8>) -> Int {
        var counts = [Int](repeating: 0, count: 256)
        for cell in cells { counts[Int(cell)] += 1 }
        return counts.indices.max { counts[$0] < counts[$1] } ?? 255
    }
}

/// What to do next while scrolling: scroll again, look again, or stop. Scrolls by itself when it
/// can; when the app may not, or the page doesn't answer, the person scrolls and this watches.
public struct ScrollDriver: Equatable, Sendable {
    public enum Outcome: Equatable, Sendable {
        case still
        case added
        /// Moved, but not settled enough to use yet.
        case waiting
        case lost
        /// One picture can't get any taller.
        case full
    }

    public enum Reason: Equatable, Sendable {
        case end
        case full
        case lostPlace

        public var note: String? {
            switch self {
            case .end: nil
            case .full: "That’s as tall as one picture can be, so it stops there"
            case .lostPlace: "The page changed while scrolling, so the picture stops there"
            }
        }
    }

    public enum Step: Equatable, Sendable {
        case scroll
        case lookAgain
        /// The person scrolls.
        case watch
        case finish(Reason)
    }

    static let stillsToEnd = 2
    static let looks = 3

    public private(set) var next: Step
    private var auto: Bool
    private var hasMoved = false
    private var stills = 0
    private var misses = 0

    public init(canScroll: Bool) {
        auto = canScroll
        next = canScroll ? .scroll : .watch
    }

    public mutating func after(_ outcome: Outcome) {
        if outcome == .full {
            next = .finish(.full)
            return
        }
        guard auto else {
            next = .watch
            return
        }
        switch outcome {
        case .added:
            hasMoved = true
            stills = 0
            misses = 0
            next = .scroll
        case .still:
            stills += 1
            next = stills < Self.stillsToEnd ? .scroll : giveUp(.end)
        case .waiting, .lost, .full:
            misses += 1
            next = misses <= Self.looks ? .lookAgain : giveUp(.lostPlace)
        }
    }

    /// Done when some of the page was captured; otherwise this page needs a person to scroll it.
    private mutating func giveUp(_ reason: Reason) -> Step {
        if hasMoved { return .finish(reason) }
        auto = false
        return .watch
    }

    /// How far to scroll at a time, in points: under half the area, so each frame shares plenty
    /// with the one before, and a prime number, so a table's rows never land exactly on other rows.
    public static func step(areaHeight: CGFloat) -> Int {
        var step = min(600, max(20, Int(areaHeight * 0.4)))
        while (2..<step).contains(where: { $0 * $0 <= step && step % $0 == 0 }) { step -= 1 }
        return step
    }

    /// An area shorter than this can't be matched reliably.
    public static let smallestArea = CGSize(width: 80, height: 100)
}
