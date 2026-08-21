# 联盟负责人和中心部长激活运行手册

批次键：`alliance-owner-activation-20260815-v1`

本批次只处理两名联盟负责人和七名中心部长：徐一鸣、郭展良为全局 `OWNER`；李靖镖、李泽宇、陈奕伟、肖子妤、赵志文、梁欣然、陈旭涛为各自中心 `ADMIN`。所有写操作由 `owner-activation` CLI 执行，不通过普通后台接口绕过权限模型。

## 安全门

- 只允许 `hsd_test -> hsd_integration -> hsd` 顺序推进；每层重新生成 plan 和快照 SHA-256。
- `plan`、`dry-run`、`verify` 是只读命令；`apply`、`rollback`、`retire-test-owner` 默认拒绝。
- 写命令必须传入 `--expected-database`、`--snapshot-sha256`，并在当前受控进程设置：

  `HSD_OWNER_ACTIVATION_CONFIRM=ACTIVATE_XU_YIMING_AND_GUO_ZHANLIANG`

- `hsd` 生产写入还必须提供位于 `.tmp/production-backups/` 下、已完成恢复演练的备份及其 SHA-256。
- 密码只能由真实用户通过登录和现有改密接口设置；禁止作为 CLI 参数、环境报告、Git、审计 JSON 或日志内容。
- 任意快照冲突、人员/中心/权限不一致、OWNER 数量不正确或回滚版本漂移都必须停止，不得强制覆盖。

## 每个环境的固定流程

```powershell
# Node 版本必须是 22.19.0；以下命令从仓库根目录执行
$env:PATH = "C:\Users\EDY\scoop\apps\nvs\current\nodejs\node\22.19.0\x64;$env:PATH"

pnpm owner-activation plan --expected-database hsd_test --output .tmp-member-audit/alliance-owner-activation-hsd-test.json
pnpm owner-activation dry-run --expected-database hsd_test
# 在该环境完成两名真实负责人的首次登录/改密后，使用 plan 输出的 SHA：
$env:HSD_OWNER_ACTIVATION_CONFIRM = "ACTIVATE_XU_YIMING_AND_GUO_ZHANLIANG"
pnpm owner-activation apply --expected-database hsd_test --snapshot-sha256 <fresh-sha>
pnpm owner-activation verify --expected-database hsd_test --snapshot-sha256 <verify-sha>
pnpm owner-activation rollback --expected-database hsd_test --snapshot-sha256 <current-sha>
```

`hsd_integration` 重复相同的 plan → 改密 → apply → verify → rollback → apply 流程。回滚只在 `test-owner` 尚未物理删除且版本门未漂移时允许。

## 生产窗口

1. 再次确认 API/前端版本、`select current_database()` 为 `hsd`，并暂停并发组织治理写入。
2. 徐一鸣、郭展良先以普通成员身份完成首次登录和改密；不在迁移器中传递密码。
3. 创建生产备份到 `.tmp/production-backups/`，恢复到临时数据库并运行 Prisma migration status；记录备份 SHA-256。
4. 生成生产 plan 和 dry-run，确认无名单外启用 OWNER/ADMIN、目标中心/学号/姓名匹配、引用基线未漂移。
5. 在短维护窗口执行：

```powershell
$env:HSD_OWNER_ACTIVATION_CONFIRM = "ACTIVATE_XU_YIMING_AND_GUO_ZHANLIANG"
pnpm owner-activation apply `
  --expected-database hsd `
  --snapshot-sha256 <production-plan-sha> `
  --backup-path ../../.tmp/production-backups/hsd-before-alliance-owner-activation-20260815.sql `
  --backup-sha256 <backup-sha> `
  --output ../../.tmp-member-audit/alliance-owner-activation-production-apply.json
pnpm owner-activation verify --expected-database hsd --snapshot-sha256 <verify-sha> --output .tmp-member-audit/alliance-owner-activation-production-verify.json
```

6. 验收两名 OWNER、七名中心 ADMIN、九个核心成员关系、四个中心全部部长、门户权限边界、公开端展示和历史媒体/项目数据。
7. 只有生产验收通过后，才允许执行 `retire-test-owner`；该命令会先把上传、项目及本批次职务的运营归属转给徐一鸣，再删除测试账号和无其他引用的测试人员档案。

## 停止与回滚

- CLI 退出码 `2`：预检或安全门不满足，确认零写入后修正输入。
- 退出码 `3`：快照/并发冲突，重新 plan；不得复用旧 SHA。
- 退出码 `4`：事务失败并已回滚；保留日志和审计现场。
- 退出码 `5`：需要人工备份恢复评估，冻结治理写入，不执行覆盖式自动恢复。
- 事务后只读/登录验收失败且版本未漂移时，重新生成当前 verify SHA 后执行 rollback；版本已漂移时停止自动回滚，依据备份和 SYSTEM 审计差异制定恢复方案。

`.tmp-member-audit/` 报告和 `.tmp/production-backups/` 备份仅保留在本机，不提交 Git。
