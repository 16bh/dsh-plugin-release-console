# 插件发布台

`dsh-plugin-release-console` 是一个 DSH 左侧栏独立面板，用于巡检、提交并发布本机的个人 DSH 插件。

## 功能

- 动态扫描本地 DSH 插件仓库。
- 展示工作区、上游、最新发布版本、发布后的提交和 Latest Release 状态。
- 解释“改了什么”以及为什么建议本次发版或合并到下版。
- 可创建 DSH 会话，让当前 DSH Agent 根据提交标题和文件统计进一步分析。
- 按提交类型给出发版建议。
- 精确选择文件后提交并推送。
- 按固定顺序执行版本提交、tag、打包、GitHub Release 和结果回读。

## 安全边界

- 只处理插件根目录的直接子目录。
- 只处理 GitHub owner 与配置一致的仓库。
- 所有写操作都要求客户端提供最新 revision，并在后端重新校验。
- 禁止工作区有改动、远端未同步或上次发布后没有新提交时发版。
- 不执行 force push、历史改写、自动丢弃改动或批量发版。

## 本地安装

```bash
dsh plugin --profile desktop add /path/to/dsh-plugin-release-console
```

默认扫描 `~/Documents/deepseek-harness/plugins`。可通过 `DSH_PLUGIN_ROOT` 和 `DSH_PLUGIN_RELEASE_OWNER` 覆盖扫描根目录与 GitHub owner。

> **注意**：当前版本把默认 GitHub owner 写死为作者账号 `16bh`，并校验提交身份邮箱为 `13450647+16bh@users.noreply.github.com`。其他人使用时需改源码中的 `owner` 默认值与第 173 行的邮箱校验，或先等后续版本把这两处参数化。
