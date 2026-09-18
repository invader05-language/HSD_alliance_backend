# 生产账号密码恢复手册

本手册只适用于经过双人核验的单个成员账号恢复。它不是公开的“忘记密码”接口，也不允许批量账号操作。

## 执行前核验

1. 确认工单包含成员姓名、账号或学号、恢复原因，以及联盟负责人作为授权执行人。
2. 在生产服务器确认数据库名为 `hsd`，服务账号和数据库备份均正常。
3. 只使用账号/学号与姓名的精确组合；仅凭姓名无法进入应用阶段。
4. 新临时密码必须符合现有策略：15～128 个字符，不能使用初始密码、常见密码或重复字符。

## 预演

在后端发布目录执行。默认行为是预演，不会更新账号、撤销会话或写入审计。

```bash
pnpm account-password-recovery -- \
  --account '<ACCOUNT_OR_STUDENT_ID>' \
  --expected-name '<MEMBER_NAME>' \
  --actor-account '<OWNER_ACCOUNT>' \
  --dry-run
```

保存输出中的 `snapshotSha`，并由第二名管理员复核脱敏目标信息、账号状态、版本和活动会话数。输出不得复制到公开工单。

## 应用

临时密码只能通过隐藏输入传入标准输入，禁止写入命令行参数、环境变量、日志、截图或聊天记录。下面示例中的密码只是占位符：

```bash
read -r -s TEMP_PASSWORD
printf '\n'
printf '%s\n' "$TEMP_PASSWORD" | pnpm account-password-recovery -- \
  --account '<ACCOUNT_OR_STUDENT_ID>' \
  --expected-name '<MEMBER_NAME>' \
  --actor-account '<OWNER_ACCOUNT>' \
  --apply \
  --confirm-database hsd \
  --snapshot-sha '<SNAPSHOT_SHA_FROM_DRY_RUN>' \
  --password-stdin \
  --reason '<TICKET_OR_RECOVERY_REASON>'
unset TEMP_PASSWORD
```

命令在事务中锁定目标账号并重新校验版本；成功后会清零失败次数、解除锁定、设置首次登录强制改密、撤销全部活动会话，并写入不含密码和哈希的 `account.password.reset` 审计事件。

## 完成验证

1. 命令输出只应包含脱敏账号、姓名、撤销会话数量、版本和审计动作。
2. 由成员本人使用临时密码登录，并在登录后设置新密码；不要由执行人代替成员留存密码。
3. 确认旧会话已失效、再次登录要求改密，且审计详情没有密码、哈希、Token、Cookie 或会话值。

任何目标歧义、快照漂移、数据库名不符或密码策略失败都应停止，不得强行重试应用。生产账号恢复失败时保留预演输出和错误代码，交由联盟负责人重新核验。
