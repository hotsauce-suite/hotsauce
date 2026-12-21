import { product } from '../brand/product'
import { request } from './client'

/** One of the member's personal access tokens, as the server lists it (ARCHITECTURE §8.1). */
export interface AccessToken {
  id: string
  name: string
  /** The token's last four characters. */
  hint: string
  createdAt: string
  lastUsedAt: string | null
}

export const tokensApi = {
  list: () => request<AccessToken[]>('/api/tokens'),
  /** The secret comes back once, here, and never again. */
  create: (name: string) =>
    request<AccessToken & { token: string }>('/api/tokens', { method: 'POST', json: { name } }),
  revoke: (id: string) =>
    request<void>(`/api/tokens/${encodeURIComponent(id)}`, { method: 'DELETE' }),
}

/**
 * The name an AI tool shows for the connector: the product's name as a slug ("hotsauce", or "acme"
 * when white-labelled), the same name the MCP server reports for itself.
 */
export function connectorName(productName: string = product()): string {
  const slug = productName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
  return slug || 'hotsauce'
}

/** The one command that connects Claude Code to this instance. */
export function claudeCodeCommand(origin: string, token: string): string {
  return `claude mcp add --transport http --scope user ${connectorName()} ${origin}/mcp --header "Authorization: Bearer ${token}"`
}

/** Claude desktop's config entry: it reaches a remote server through the mcp-remote bridge. */
export function claudeDesktopConfig(origin: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [connectorName()]: {
          command: 'npx',
          args: [
            '-y',
            'mcp-remote@0.15.2',
            `${origin}/mcp`,
            '--header',
            // mcp-remote expands ${MCP_AUTH} from env; it is not a JS template.
            // biome-ignore lint/suspicious/noTemplateCurlyInString: a literal for mcp-remote
            'Authorization:${MCP_AUTH}',
          ],
          env: { MCP_AUTH: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  )
}

/** The server's MCP address, for tools that take a URL. */
export function mcpUrl(origin: string): string {
  return `${origin}/mcp`
}

/** The header every token-based tool sends. */
export function authHeader(token: string): string {
  return `Authorization: Bearer ${token}`
}

/** Cursor's `~/.cursor/mcp.json` entry: a remote server with a URL and headers. */
export function cursorConfig(origin: string, token: string): string {
  return JSON.stringify(
    {
      mcpServers: {
        [connectorName()]: {
          url: mcpUrl(origin),
          headers: { Authorization: `Bearer ${token}` },
        },
      },
    },
    null,
    2,
  )
}

/** The environment variable Codex reads the token from ("HOTSAUCE_TOKEN"). */
export function codexTokenVar(): string {
  const name = connectorName().toUpperCase().replace(/-/g, '_')
  // A shell variable can't start with a digit ("3M_TOKEN").
  return /^[0-9]/.test(name) ? `_${name}_TOKEN` : `${name}_TOKEN`
}

/**
 * Codex's `~/.codex/config.toml` table: a Streamable HTTP server whose bearer token comes from an
 * environment variable (Codex docs, checked Nov 14 2026).
 */
export function codexConfig(origin: string): string {
  return `[mcp_servers.${connectorName()}]\nurl = "${mcpUrl(origin)}"\nbearer_token_env_var = "${codexTokenVar()}"`
}

/** The shell line that gives Codex the token. */
export function codexExport(token: string): string {
  return `export ${codexTokenVar()}="${token}"`
}

/** A clear default token label for one-click agent setup, e.g. "Agent setup (Dec 21)". */
export function agentSetupTokenName(now: Date = new Date()): string {
  const month = now.toLocaleString('en-US', { month: 'short' })
  return `Agent setup (${month} ${now.getDate()})`
}

/**
 * A self-contained prompt someone can paste straight into Claude Code, Cursor, Codex, or another
 * local AI agent so the agent connects itself to this workspace's MCP server and verifies access.
 */
export function agentSetupPrompt(
  origin: string,
  token: string,
  productName: string = product(),
): string {
  const slug = connectorName(productName)
  const url = mcpUrl(origin)
  const envVar = codexTokenVar()
  return [
    `Connect yourself to my ${productName} workspace using its remote MCP server, then verify the connection works.`,
    '',
    `Connector name: ${slug}`,
    `MCP server URL: ${url}`,
    `Authorization header: Bearer ${token}`,
    '',
    'Use the setup that matches the tool you are running in:',
    `- Claude Code: run \`claude mcp add --transport http --scope user ${slug} ${url} --header "Authorization: Bearer ${token}"\``,
    `- Cursor: add "${slug}" with \`url\` "${url}" and \`headers.Authorization\` "Bearer ${token}" inside \`mcpServers\` in \`~/.cursor/mcp.json\``,
    `- Codex: add \`[mcp_servers.${slug}]\` with \`url = "${url}"\` and \`bearer_token_env_var = "${envVar}"\` to \`~/.codex/config.toml\`, and export \`${envVar}="${token}"\` in my shell profile`,
    '- Other MCP client: configure a Streamable HTTP MCP server with the URL and Authorization header above.',
    '',
    'Important:',
    '- Treat the token like a password. Never commit it to git or paste it into any file inside a repository.',
    `- Once connected, run a quick read-only check (such as searching ${productName} or listing my recent meetings) and confirm you can reach my workspace.`,
  ].join('\n')
}
