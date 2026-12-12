# 错误处理参考

当 Netcatty CLI 返回错误、超时、阻塞、需要审批或找不到 session 时阅读。

## 处理规则

- 将 Netcatty CLI 返回的错误视为权威结果，不绕过安全校验或尝试替代启动方式。
- 报告 Netcatty 返回的 `code` 与 `message`。
- `APP_NOT_RUNNING`：提示启动 Netcatty 桌面应用。
- `SESSION_NOT_FOUND`：重新执行 `env --json` 获取宿主环境绑定的当前 scope 内 session。
- `COMMAND_ALREADY_RUNNING`：在有限恢复预算内检查/等待当前 session 的在途命令完成，或使用已有 job 的 poll/stop，不要并行重试或无限等待（参考 `control-commands.md`）。
- 瞬时断连或启动失败：按 `control-commands.md` 的有界重试/退避策略处理；认证、权限、scope 或用户显式取消失败不要反复重连或切换入口。
- `RPC_TIMEOUT` 或执行超时/响应丢失：命令执行结果可能未知，先检查结果再决定是否重试，勿直接重放可能产生副作用的写命令；长任务场景切换到 `job-start`。
- 审批拒绝或 observer 模式：报告当前权限状态。
- 安全策略拦截：保留原始错误，选择更直接、更小的命令形态。

## 输出格式

```text
Netcatty CLI 返回错误：
code: <code>
message: <message>
```

随后给出下一步动作，例如重新发现 session、等待任务完成、请求用户在 Netcatty UI 中调整权限。
