import DictateCore
import Foundation
import Testing

struct TaskLayoutTests {
    @Test func layoutsOnlyApplyToInboxAndProjects() {
        for path in ["/tasks", "/tasks/", "/tasks/project/team/Design%20work"] {
            #expect(TaskLayout.supports(URL(string: "https://example.test" + path)))
        }
        for path in ["/tasks/item/team/1", "/tasks/today", "/tasks/import", "/tasks/project/team", "/docs"] {
            #expect(!TaskLayout.supports(URL(string: "https://example.test" + path)))
        }
        #expect(!TaskLayout.supports(nil))
        #expect(TaskLayout.list.key == "1")
        #expect(TaskLayout.board.key == "2")
    }
}
