import Foundation

/// Download-only ordering shared with the web and Android policy tests. Does not participate in playback routing.
enum DownloadLinePolicy {
    static func quality(label: String, explicit: Int = 0) -> Int {
        if explicit > 0 { return explicit }
        if label.range(of: #"4K|UHD"#, options: .caseInsensitive) != nil { return 2160 }
        if let range = label.range(of: #"\d{3,4}\s*[pP]?"#, options: .regularExpression),
           let number = Int(String(label[range].filter(\.isNumber))) { return number }
        if label.range(of: #"高清|HD"#, options: .caseInsensitive) != nil { return 720 }
        return 0
    }

    static func category(label: String, quality: Int = 0) -> Int {
        let resolved = self.quality(label: label, explicit: quality)
        if label.contains("官方") && resolved == 1080 { return 0 }
        if resolved == 1080 { return 1 }
        if label.contains("官方") { return 2 }
        return 3
    }

    static func ordered<T>(_ lines: [T], label: (T) -> String, quality: (T) -> Int) -> [T] {
        lines.enumerated().sorted { lhs, rhs in
            let a = category(label: label(lhs.element), quality: quality(lhs.element))
            let b = category(label: label(rhs.element), quality: quality(rhs.element))
            return a == b ? lhs.offset < rhs.offset : a < b
        }.map(\.element)
    }
}
