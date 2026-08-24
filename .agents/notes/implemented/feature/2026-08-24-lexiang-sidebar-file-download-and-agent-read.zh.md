# Agent Note: Lexiang sidebar file/HTML open and agent-read

Status: implemented

## Problem

乐享知识库侧边栏抽屉把 file/HTML 条目当作"无链接的叶子节点"处理：「打开链接」被禁用，「让 Agent 读取」提示"无法生成文档链接"。抽屉会渲染复盘业务卡（复盘卡），这些卡片以 **file** 条目存在（`entry_type: "file"`、`target_id` = 文件 id、各种 `extension`），没有 `/pages/<id>` 网页链接，所以两个动作对它们都不生效。

## Decision

`download` Remote 方法把 file 条目解析为临时 HTTPS 下载地址：`entry_describe_entry` → `target_id`（真实文件 id，与条目 id 不同，绝不用 entry id 兜底）→ `file_download_file` → 已确认资产域名（`*.lexiang-asset.com`，仅 HTTPS）上的签名 `url`。只有 `entry_type === "file"` 可解析下载；页面、目录、空间一律显式失败。

在浏览器侧，「打开链接」对 file 条目直接打开下载地址（`window.open(url, "noopener,noreferrer")`）——一步下载。「让 Agent 读取」不再要求网页链接：它把 entry id 交给 Agent，由 Agent 通过乐享 MCP（`entry_describe_entry` → `file_download_file` → 解析）读取并总结。页面条目保留 `/pages/<id>` 链接并在新标签页打开。`noreferrer` 把本应用来源从这两个请求的 Referer 中去掉，资产 CDN 的 EdgeOne 防盗链规则否则会拒绝（HTTP 567）。抽屉同时展示下载的加载/错误状态与重试路径，并在解析期间防止重复点击。

## Alternatives considered

- **解析出 URL 后再渲染一个用户可点击的下载链接** —— 规避 await 之后 `window.open` 的弹窗拦截风险，但多一次点击；用户选择了"一步直接下载"。
- **同步打开占位窗口再设置 `location`** —— 弹窗安全，但占位窗口跳转的 Referer 更难保证为空，而资产域名防盗链恰恰要求空 Referer。

## Consequences

file/HTML 条目现在可一步下载、可被 Agent 读取。代价：`window.open` 前的异步间隙在某些浏览器可能被弹窗拦截，会以可重试错误暴露而非静默失败；且 file 条目不再从抽屉打开乐享内的 `/teams/…/docs/…` 页面（改为下载），搜索结果与树浏览行为现已一致。服务保持只读——未新增对知识库的写入。
