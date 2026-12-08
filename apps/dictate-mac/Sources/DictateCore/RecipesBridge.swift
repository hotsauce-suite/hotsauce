import Foundation

/// Recipes in the app's menus (docs/PLAN-recipes.md R13). The suite's page tells the app the
/// member's recipes through the `hotsauceRecipes` handler (apps/web/src/components/recipes/
/// macBridge.ts); the menu bar menu and the Dock menu list them in a Recipes submenu, and picking
/// one opens the page that runs it in Ask.
public enum RecipesBridge {
    public static let handlerName = "hotsauceRecipes"
    public static let menuTitle = "Recipes"
    /// Where the last list is kept, so the menus have it before the page loads again.
    public static let defaultsKey = "recipes"
    static let most = 50

    public struct Recipe: Equatable, Sendable {
        public let id: String
        public let name: String
        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    /// Reads what the page posted, `{ recipes: [{ id, name }] }`; nil for anything else (strict,
    /// since any script on the page can post to the handler). Bad entries are left out.
    public static func parse(_ body: Any) -> [Recipe]? {
        guard let dict = body as? [String: Any], let list = dict["recipes"] as? [Any] else { return nil }
        return Array(list.compactMap(recipe).prefix(most))
    }

    static func recipe(_ entry: Any) -> Recipe? {
        guard let dict = entry as? [String: Any],
              let id = dict["id"] as? String, isID(id),
              let name = dict["name"] as? String
        else { return nil }
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed.count <= 60 else { return nil }
        return Recipe(id: id, name: trimmed)
    }

    /// Lowercase letters, digits and hyphens, as recipe files are named.
    static func isID(_ id: String) -> Bool {
        id.range(of: #"^[a-z0-9][a-z0-9-]{0,63}$"#, options: .regularExpression) != nil
    }

    /// The page that runs a recipe in Ask.
    public static func path(for id: String) -> String {
        "/today?recipe=\(id)"
    }

    /// The list as kept in UserDefaults, and back.
    public static func stored(_ recipes: [Recipe]) -> [[String: String]] {
        recipes.map { ["id": $0.id, "name": $0.name] }
    }

    public static func restore(_ value: Any?) -> [Recipe] {
        guard let value else { return [] }
        return parse(["recipes": value]) ?? []
    }
}
