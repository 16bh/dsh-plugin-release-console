在 DSH 左侧栏打开「插件发布台」，可以查看本人在本机安装的 DSH 插件工作区、远端、tag 与 Release 状态。没有配置远端的本地开发插件也会显示；已经配置但不属于目标 GitHub owner 的仓库不会纳入。

GitHub owner 优先来自 `DSH_PLUGIN_RELEASE_OWNER`，否则读取当前 `gh` 登录账号。面板会检查仓库级 `user.name` 和 `user.email`，接受 `<owner>@users.noreply.github.com` 与 `<数字>+<owner>@users.noreply.github.com`；缺失或不匹配都会列为阻塞项，并传给绑定的维护会话。

每个插件可绑定一个长期 DSH 维护会话。首次点击会创建并保存绑定，后续点击复用同一会话，把最新提交、工作区文件和变更统计发给当前 DSH Agent。提交、推送和发版由用户在该会话中继续要求 Agent 执行；面板自身不再提供 Git 写操作。

如果插件已绑定会话且当前建议为“无动作”，点击后只打开原会话，不再重复发送分析提示。首屏只读取本地 Git 状态，Release 信息在选中插件详情时按需查询。

无远端插件的维护会话会先确认是创建新的 GitHub 仓库还是绑定已有仓库，再按 DSH 插件开源与发布规范继续处理。

插件默认扫描 `~/Documents/deepseek-harness/plugins`，可通过 `DSH_PLUGIN_ROOT` 修改。可通过 `DSH_PLUGIN_RELEASE_OWNER` 覆盖自动识别的 GitHub owner，通过 `DSH_PLUGIN_RELEASE_EMAIL` 覆盖预期邮箱。

插件与会话的绑定保存在 `~/.dsh/plugin-release-console/state.json`。
