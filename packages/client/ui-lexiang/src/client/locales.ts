/** `lexiang` namespace dictionaries: the drawer chrome and tree copy. */

const zh = {
  'action.title': '乐享知识库',
  'panel.title': '乐享知识库',
  'panel.close': '关闭',
  'search.placeholder': '搜索文档…',
  'search.empty': '没有匹配的文档',
  'tree.loading': '加载中…',
  'tree.error': '加载失败',
  'tree.retry': '重试',
  'tree.empty': '暂无内容',
  'tree.truncated': '结果已达到展示上限',
  'tree.teams': '团队',
  'node.team': '团队',
  'node.space': '知识库',
  'node.folder': '目录',
  'node.page': '文档',
  'node.file': '文件',
  'menu.open': '打开链接',
  'menu.agent': '让 Agent 读取',
  'agent.sent': '已发送给当前会话',
  'agent.noSession': '没有可用的会话',
  'agent.invalidLink': '无法生成文档链接',
  'agent.rejected': '发送被拒绝，请重试',
  'agent.failed': '发送失败，请重试',
  'browse.error': '乐享连接失败',
  'root.error': '无法连接乐享，请检查 MCP token',
} satisfies Record<string, string>

const en: Record<keyof typeof zh, string> = {
  'action.title': 'Lexiang KB',
  'panel.title': 'Lexiang Knowledge Base',
  'panel.close': 'Close',
  'search.placeholder': 'Search documents…',
  'search.empty': 'No matching documents',
  'tree.loading': 'Loading…',
  'tree.error': 'Failed to load',
  'tree.retry': 'Retry',
  'tree.empty': 'Nothing here',
  'tree.truncated': 'Results truncated at display cap',
  'tree.teams': 'Teams',
  'node.team': 'Team',
  'node.space': 'Space',
  'node.folder': 'Folder',
  'node.page': 'Page',
  'node.file': 'File',
  'menu.open': 'Open link',
  'menu.agent': 'Ask agent to read',
  'agent.sent': 'Sent to current session',
  'agent.noSession': 'No session available',
  'agent.invalidLink': 'Cannot build document link',
  'agent.rejected': 'Prompt rejected, retry',
  'agent.failed': 'Send failed, retry',
  'browse.error': 'Lexiang connection failed',
  'root.error': 'Cannot reach Lexiang — check the MCP token',
}

/** The `lexiang` namespace key union. */
export type LexiangKey = keyof typeof zh

export { zh, en }
