# `@deepseek-ai/dsh-lexiang-service`

Read-only Host Remote bridge for the Lexiang knowledge-base tools. The service
normalizes browse, search, identity, describe, and download results for the
browser sidebar.

The bridge uses directly registered tools when available. For the discovery
catalog exposed by current Lexiang MCP servers, it sends unregistered tool
names and their argument objects through `mcp__lexiang__call_tool`. Selection
uses the current registry on each call, including after an MCP reconnect.

No runtime invariant companion is published because the service is a thin
read-only projection of the MCP tool registry.
