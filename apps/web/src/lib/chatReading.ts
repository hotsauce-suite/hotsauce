/**
 * Whether any chat room is read for context, as last seen in Settings this session. The boot
 * health check says so once per page load; switching a room's "Read for context" in Settings
 * updates it here, so ⌘K starts or stops searching chat without a reload.
 */
let seen: boolean | null = null

export function noteChatRoomsRead(anyRead: boolean): void {
  seen = anyRead
}

/** The latest answer from Settings, or the boot flag when Settings hasn't been opened. */
export function chatRoomsRead(bootFlag: boolean | undefined): boolean {
  return seen ?? bootFlag !== false
}

/** Tests only. */
export function resetChatRoomsRead(): void {
  seen = null
}
