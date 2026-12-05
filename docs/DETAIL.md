在 DSH 左侧栏打开「插件发布台」，可以查看本人在本机安装的 DSH 插件工作区、远端、tag 与 Release 状态。

提交操作只暂存勾选文件，并在写入前重新校验仓库状态、GitHub 身份和插件自查结果。发版操作要求工作区干净且与远端同步，并严格按版本提交、push、tag、固定名安装包、GitHub Release 和回读校验的顺序执行。

插件默认扫描 `~/Documents/deepseek-harness/plugins`，可通过 `DSH_PLUGIN_ROOT` 修改；默认 GitHub owner 为 `16bh`，可通过 `DSH_PLUGIN_RELEASE_OWNER` 修改。

提交前的身份校验只接受 owner 账号及其 noreply 邮箱（`<id>+<owner>@users.noreply.github.com`），换 owner 时需同步调整源码中的邮箱校验。
