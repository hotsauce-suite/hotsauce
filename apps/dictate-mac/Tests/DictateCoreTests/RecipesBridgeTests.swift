import DictateCore
import Foundation
import Testing

/// docs/PLAN-recipes.md R13: the app's side of the recipes bridge.
struct RecipesBridgeTests {
    @Test func readsThePagesRecipes() {
        let recipes = RecipesBridge.parse(["recipes": [
            ["id": "my-open-to-dos", "name": "My open to-dos"],
            ["id": "what-did-we-decide", "name": " What did we decide about… "],
        ]])
        #expect(recipes == [
            .init(id: "my-open-to-dos", name: "My open to-dos"),
            .init(id: "what-did-we-decide", name: "What did we decide about…"),
        ])
    }

    @Test func leavesOutWhatIsntARecipe() {
        #expect(RecipesBridge.parse("nope") == nil)
        #expect(RecipesBridge.parse(["other": 1]) == nil)
        let recipes = RecipesBridge.parse(["recipes": [
            ["id": "../x", "name": "Bad id"],
            ["id": "ok", "name": ""],
            ["id": "long", "name": String(repeating: "a", count: 81)],
            ["id": "fine", "name": "Fine"],
            "string",
        ]])
        #expect(recipes == [.init(id: "fine", name: "Fine")])
    }

    @Test func opensThePageThatRunsIt() {
        #expect(RecipesBridge.path(for: "prep-my-day") == "/today?recipe=prep-my-day")
    }

    @Test func keepsTheListBetweenLaunches() {
        let list: [RecipesBridge.Recipe] = [.init(id: "a", name: "A")]
        #expect(RecipesBridge.restore(RecipesBridge.stored(list)) == list)
        #expect(RecipesBridge.restore(nil) == [])
    }
}
