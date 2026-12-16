import DictateCore
import Testing

@Suite struct DailyEditionTests {
    @Test func opensTheEditionTabInLinks() {
        #expect(DailyEdition.title == "Daily Edition")
        #expect(DailyEdition.path == "/links?view=edition")
    }
}
