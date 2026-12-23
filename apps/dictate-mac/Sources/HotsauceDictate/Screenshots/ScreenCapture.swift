import AppKit
import DictateCore
import ScreenCaptureKit

/// One display's frame, grabbed before the overlay showed (docs/PLAN-screenshots.md R8).
struct FrozenDisplay {
    let display: CaptureDisplay
    let image: CGImage
    let screen: NSScreen
}

/// Every display's frame and the windows that were on screen at that moment, front to back.
struct FrozenScreens {
    let displays: [FrozenDisplay]
    let windows: [CaptureWindow]
}

enum ScreenCapture {
    enum Failure: Error {
        /// macOS refused: Screen Recording is off for the app.
        case notAllowed
        case nothingCaptured
    }

    /// Grabs each display at its native pixel size with ScreenCaptureKit (needs Screen Recording),
    /// leaving out the given windows of ours (a preview still on screen).
    @MainActor
    static func grab(excluding windowNumbers: Set<Int>) async throws -> FrozenScreens {
        do {
            return try await grabFrames(excluding: windowNumbers)
        } catch let failure as Failure {
            throw failure
        } catch {
            // Decided by the error itself (and macOS's check only as a fallback), so a stale
            // check neither blocks a capture that works nor hides a real failure.
            let ns = error as NSError
            throw ScreenRecordingCheck.isPermissionFailure(domain: ns.domain, code: ns.code, preflightAllowed: Permissions.screenRecordingGranted)
                ? Failure.notAllowed : error
        }
    }

    @MainActor
    private static func grabFrames(excluding windowNumbers: Set<Int>) async throws -> FrozenScreens {
        let windows = windowList()
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        let excluded = content.windows.filter { windowNumbers.contains(Int($0.windowID)) }
        var frozen: [FrozenDisplay] = []
        for display in content.displays {
            guard let screen = screen(for: display.displayID) else { continue }
            let bounds = CGDisplayBounds(display.displayID)
            let configuration = Self.configuration(for: display.displayID, screen: screen)
            let filter = SCContentFilter(display: display, excludingWindows: excluded)
            let image = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
            // The frame's own size is the truth for the crop.
            let captured = CaptureDisplay(id: display.displayID, frame: bounds, pixelWidth: image.width, pixelHeight: image.height)
            frozen.append(FrozenDisplay(display: captured, image: image, screen: screen))
        }
        // No frames at all is what a refused capture can look like too.
        guard !frozen.isEmpty else { throw Permissions.screenRecordingGranted ? Failure.nothingCaptured : Failure.notAllowed }
        return FrozenScreens(displays: frozen, windows: windows)
    }

    /// The whole display at its native pixels, without the pointer.
    @MainActor
    private static func configuration(for displayID: CGDirectDisplayID, screen: NSScreen) -> SCStreamConfiguration {
        let bounds = CGDisplayBounds(displayID)
        let mode = CGDisplayCopyDisplayMode(displayID)
        let configuration = SCStreamConfiguration()
        configuration.width = mode?.pixelWidth ?? Int(bounds.width * screen.backingScaleFactor)
        configuration.height = mode?.pixelHeight ?? Int(bounds.height * screen.backingScaleFactor)
        configuration.showsCursor = false
        configuration.captureResolution = .best
        return configuration
    }

    /// Grabs one area again and again (scrolling capture, R21), with the windows left out decided
    /// once. The whole display is grabbed and cropped, as for a single shot, so the pixels match.
    @MainActor
    struct Grabber {
        fileprivate let filter: SCContentFilter
        fileprivate let configuration: SCStreamConfiguration
        fileprivate let display: CaptureDisplay
        fileprivate let rect: CGRect

        func grab() async throws -> CGImage {
            let frame = try await SCScreenshotManager.captureImage(contentFilter: filter, configuration: configuration)
            guard let image = ScreenshotImage.crop(frame, display: display, to: rect) else { throw Failure.nothingCaptured }
            return image
        }
    }

    @MainActor
    static func grabber(for display: CaptureDisplay, rect: CGRect, excluding windowNumbers: Set<Int>) async throws -> Grabber {
        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
        guard let shown = content.displays.first(where: { $0.displayID == display.id }), let screen = screen(for: display.id)
        else { throw Failure.nothingCaptured }
        let excluded = content.windows.filter { windowNumbers.contains(Int($0.windowID)) }
        return Grabber(
            filter: SCContentFilter(display: shown, excludingWindows: excluded),
            configuration: Self.configuration(for: display.id, screen: screen),
            display: display,
            rect: rect
        )
    }

    static func screen(for displayID: CGDirectDisplayID) -> NSScreen? {
        NSScreen.screens.first {
            ($0.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber)?.uint32Value == displayID
        }
    }

    /// The on-screen windows, front to back, in global top-left points. CGWindowList documents
    /// that order (ScreenCaptureKit's list doesn't promise one), and frames and owners need no
    /// permission.
    static func windowList() -> [CaptureWindow] {
        guard let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return [] }
        return list.compactMap { info in
            guard let number = info[kCGWindowNumber as String] as? NSNumber,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let frame = CGRect(dictionaryRepresentation: bounds as CFDictionary)
            else { return nil }
            return CaptureWindow(
                id: number.uint32Value,
                frame: frame,
                layer: (info[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0,
                ownerPID: (info[kCGWindowOwnerPID as String] as? NSNumber)?.int32Value ?? 0,
                ownerName: info[kCGWindowOwnerName as String] as? String,
                alpha: (info[kCGWindowAlpha as String] as? NSNumber)?.doubleValue ?? 1
            )
        }
    }
}
