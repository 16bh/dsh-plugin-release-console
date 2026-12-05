# 插件发布台

`dsh-plugin-release-console` 是一个 DSH 左侧栏独立面板，用于巡检、提交并发布本机的个人 DSH 插件。

## 功能

- 动态扫描本地 DSH 插件仓库。
- 展示工作区、上游、最新 tag、tag 后提交和 Latest Release 状态。
- 按提交类型给出发版建议。
- 精确选择文件后提交并推送。
- 按固定顺序执行版本提交、tag、打包、GitHub Release 和结果回读。

## 安全边界

- 只处理插件根目录的直接子目录。
- 只处理 GitHub owner 与配置一致的仓库。
- 所有写操作都要求客户端提供最新 revision，并在后端重新校验。
- 禁止工作区有改动、远端未同步或没有 tag 后提交时发版。
- 不执行 force push、历史改写、自动丢弃改动或批量发版。

## 本地安装

```bash
dsh plugin --profile desktop add /path/to/dsh-plugin-release-console
```

默认扫描 `~/Documents/deepseek-harness/plugins`。可通过 `DSH_PLUGIN_ROOT` 和 `DSH_PLUGIN_RELEASE_OWNER` 覆盖扫描根目录与 GitHub owner。
