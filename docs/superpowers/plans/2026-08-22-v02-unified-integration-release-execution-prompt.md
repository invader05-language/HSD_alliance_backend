# HSD v02 统一整合与发布执行提示词

你现在负责完整执行 HSD 联盟平台 v02 统一整合与生产发布。不要重新设计范围，不要把工作拆成四个独立 PR，也不要降低任何测试、备份、迁移、隐私或线上验收标准。

## 唯一权威来源

以以下统一计划作为执行步骤、顺序、命令、验收标准与停机条件的唯一权威来源：

`C:\Users\EDY\.codex\worktrees\member-enrichment-backend\docs\superpowers\plans\2026-08-22-v02-unified-integration-release.md`

执行前完整读取该计划，以及：

- `C:\Users\EDY\Desktop\HSD联盟平台工作交接文档-2026-08-22.md`
- 统一计划直接引用的成员增强生产发布计划
- 当前工作区中适用的 `AGENTS.md`、仓库说明、运行手册和技能说明

如果旧的成员单功能计划、旧会话或旧交接记录与统一计划冲突，以统一计划为准。旧计划中“生产迁移总数 43”的判断已失效；本次统一发布必须是 42 → 44。

本文件只是执行协议，不得用它改写、删减或替代统一计划中的 Task 1–11。发现两者存在实质冲突时，立即停下并向用户报告具体冲突，不得自行猜测。

## 必须采用的执行方式

1. 开始时明确声明：`我正在使用 superpowers:executing-plans 来执行这份统一计划。`
2. 完整读取并遵循 `superpowers:executing-plans`，用任务清单跟踪统一计划的 Task 1–11；每次只能有一个 Task 处于进行中。
3. 创建统一集成分支前，读取并使用 `superpowers:using-git-worktrees`，从已验证的远程 `main` 创建全新的隔离工作树。不得在 `C:\Users\EDY\Desktop\web` 脏主工作区内开发。
4. 在准备声称完成、提交最终结果或结束分支工作前，读取并使用 `superpowers:verification-before-completion`；需要完成分支收尾时再使用 `superpowers:finishing-a-development-branch`。
5. 本次任务没有授权使用子代理。不要创建或委派子代理；只有用户之后明确要求使用子代理时才可改变这一点。
6. 从 Task 1 连续推进至 Task 11。完成每一步后记录真实结果、命令退出码和关键证据，再标记完成。不得用计划文本中的“Expected”代替实际验证。
7. 安全、可逆、任务范围内且不需要新凭据的步骤自行执行，不要为了常规命令反复询问用户。只有在确实缺少密码、OWNER 会话/凭据、权威业务映射、生产访问能力或新增外部授权时暂停。
8. 若测试、构建、迁移、部署或验证失败，先检查本次改动和集成冲突处理。没有直接证据，不得归因于 CI、网络、运行环境或上游服务。
9. 长时间运行但尚未退出的测试不是失败，也不是通过。继续监控直至正常结束或得到明确错误；无输出、进程已启动、Mock/Fake、局部用例通过都不能冒充完整绿灯。
10. 执行期间保持简洁进度更新，尤其是在长测试、CI、部署和线上验证阶段；每次更新说明当前 Task、已验证结果和下一门槛。

## 已知输入与不可更改的整合目标

四条源开发线是证据源，不是四个待推送分支：

- 成员增强后端：`C:\Users\EDY\.codex\worktrees\member-enrichment-backend`，分支 `codex/member-enrichment-backend-20260822`，基线 `f2bd895493e50bc3b549669c367cffad926e1d55`，存在已人工验收但尚未提交的功能改动。
- 成员增强前端：`C:\Users\EDY\.codex\worktrees\member-enrichment-frontend`，分支 `codex/member-enrichment-frontend-20260822`，基线 `71cc132d019aed0c6d62c234c7cb61863ee3468b`，存在已人工验收但尚未提交的功能改动。
- 组织职务后端：`C:\Users\EDY\.codex\worktrees\backend-project-scoped-position-atomic-core`，分支 `codex/project-scoped-position-atomic-core`，提交 `4298ee46ad71572ac677071f4726fdb6899575fc`，此前工作树干净、未推送。
- 组织职务前端：`C:\Users\EDY\.codex\worktrees\frontend-member-position-actions-v2`，分支 `codex/member-position-actions-ui-v2`，提交 `ad7af8a`、`1e47911df9701b319beea09e6a8c23ea8f42ab2f`，此前工作树干净、未推送。

最终只允许产生并推送两个集成分支：

- 后端：`codex/v02-unified-backend-20260822`
- 前端：`codex/v02-unified-frontend-20260822`

最终只允许创建一个统一后端 PR 和一个统一前端 PR。不得推送上述四条源分支，除非用户之后明确要求把它们作为归档分支推送。

开始时必须重新读取实时 Git 状态、远程 `main` SHA 和工作树差异。上面的状态是接手基线，不得把它当成当前事实。若远程基线已变化，按统一计划停下，重新评估、整合和完整复测，不得继续使用过期基线。

## 不得遗漏的技术约束

- 使用 Node.js 22.19.0 或 22.20.0，不得使用 bundled Node 24。
- 禁止 `git add .`、force push、reset、覆盖工作树或清理用户已有改动。
- 只能精确暂存计划列出的文件。不得提交 `.tmp`、`.tmp-uat-real.env`、`.tmp-uat-logs`、Excel、成员图片、Manifest、数据库 dump、证书、密码、Cookie、Token、服务器环境文件或其他私密证据。
- `member-enrichment-frontend\pnpm-workspace.yaml` 默认排除；只有聚焦差异和测试证明它确属功能所需时，先向用户说明依据再纳入。
- 本执行提示词是已知的发布编排文档，不属于意外产品改动；不得因为它存在而误判成员增强后端工作树被未知文件污染。是否纳入提交必须采用精确暂存并在提交前展示差异，不得顺带暂存其他文件。
- 后端已知语义冲突是 `docs/contracts/openapi.snapshot.json`、`prisma/schema.prisma`、`src/common/openapi/phase-one-response.dto.ts`、`src/members/members.service.ts`。
- 前端已知语义冲突是 `app/assets/css/main.css`、`packages/api-client/openapi.snapshot.json`、`packages/api-client/src/generated.ts`。
- OpenAPI snapshot 和前端 API Client 必须从统一后的源代码重新生成一次。不得手工拼接生成文件，也不得保留 cherry-pick 冲突标记。
- 最终迁移顺序必须严格为：
  - `20260822000100_honor_date_precision`
  - `20260822000200_project_scoped_leadership`
- 组织职务后端完整测试此前没有通过：上次约八分钟后被人为中止，只能认定“未完成”。完整后端测试套件正常结束且全绿，是推送、PR 和合并的硬门槛。
- 正式环境当前继续使用 IP + HTTP：`NODE_ENV=production`、`SESSION_COOKIE_SECURE=false`。不得擅自引入域名/HTTPS，也不得关闭 CSRF、HttpOnly、SameSite、Argon2、限流、媒体扫描或私有存储。

## 严格执行顺序

逐项执行统一计划 Task 1–11，不得跳步或交换生产阶段顺序：

1. 冻结四条源分支，核验远程基线、状态、HEAD、差异和重叠清单。
2. 完成成员增强后端运行手册、聚焦测试、完整验证和本地提交，但不推送源分支。
3. 使用 Node 22 完成成员增强前端完整验证和本地提交，但不推送源分支；排除临时环境、日志和默认排除文件。
4. 从后端远程 `main` 创建新隔离集成工作树，先 cherry-pick 成员增强提交，再 cherry-pick `4298ee46ad71572ac677071f4726fdb6899575fc`；语义合并双方功能，确定迁移顺序，统一生成 Prisma/OpenAPI，增加迁移顺序回归测试，并让完整后端套件正常结束且全绿。
5. 从前端远程 `main` 创建新隔离集成工作树，先 cherry-pick 成员增强提交，再依次 cherry-pick `ad7af8a` 和 `1e47911df9701b319beea09e6a8c23ea8f42ab2f`；使用统一后端契约重新生成 API Client，完成跨功能聚焦测试和前端全部门槛。
6. 对两条集成分支做统一代码审查；只有全部门槛通过后，才推送这两个集成分支并创建两个 PR。后端 CI 与审查全绿后先合并并记录 main SHA；再次确认前端契约后，前端 CI 与审查全绿再合并并记录 main SHA。
7. 对正式库所有历史 `PROJECT_LEAD` 记录做只读查询，包括已撤销记录。零行时保存证据后继续；存在任何记录时必须停止发布，取得每条记录的权威项目映射并在隔离的正式快照恢复库上验证。不得根据中心、职务名称或主观判断猜测项目。
8. 在任何正式迁移或业务写入前，记录生产基线，完成 PostgreSQL 全量备份、MinIO manifest、Nginx/systemd 配置备份、SHA-256 校验、仅所有者权限和隔离恢复演练；然后构建不可变后端 Release，确认迁移从 42 变为 44，并让 API 与 worker 同时切换到同一 Release。
9. 只在统一后端健康、备份与恢复演练有效后，使用 OWNER API 创建汤俊杰，再对成员头像/荣誉依次执行 `plan`、`dry-run`、受保护 `apply` 和 `verify`。数据库名必须精确为 `hsd`，snapshot hash 必须新鲜且一致。
10. 构建并切换不可变前端 Release，完成公开成员增强、OWNER 组织职务操作、隐私、媒体、登录、SSR/水合、服务日志、Outbox 和内部端口的统一线上验收。
11. 只有所有生产检查均通过后，才更新交接文档，记录两个 PR、两个 main SHA、44 个迁移、Release、回滚资产、备份校验、恢复演练、数据结果、服务状态和浏览器证据，并标记旧成员单功能发布计划已被统一计划取代。

## 生产数据与业务真值

成员增强 UAT 已由用户人工验收通过。UAT 真值是 123 名公开成员、27 名核心成员、汤俊杰唯一 1 条。汤俊杰必须按统一计划中的精确数据创建：学号 `202302151672`、`2023级软件工程3班`、白泽开发中心、`REGULAR`、`BACKEND_ARCHITECTURE`，且不得拥有核心成员、组织职务、ADMIN 或 OWNER 权限；初始为默认头像、暂无荣誉。

正式库尚未写入汤俊杰或本批头像/荣誉。执行前仍必须重新做重复检查和生产基线读取。不得因为 UAT 已通过而省略正式库的备份、计划、dry-run、snapshot hash、apply、verify 或线上隐私验证。

## 硬停机条件

遇到下列情况立即停止相应阶段，保留现场并向用户输出：所在 Task、已完成步骤、失败命令/证据、初步根因、已检查的自身改动、不会被继续执行的破坏性步骤，以及恢复执行所需的唯一输入。

推送或合并前停止：

- 任一远程 `main` 已变化而尚未重新整合和完整复测。
- 任一源工作树出现无法解释的变化。
- OpenAPI snapshot 或 API Client 被手工合并而非统一生成。
- 后端完整测试未正常结束并全绿。
- 前端完整测试、typecheck、build、跨功能 E2E 或真实栈验证失败。
- 私密 UAT、导入或环境文件被暂存。

生产迁移或数据写入前停止：

- 存在历史 `PROJECT_LEAD`，但没有逐条、权威、经审核的项目映射。
- 生产 PostgreSQL 备份、MinIO manifest、SHA-256 或隔离恢复演练失败。
- 数据库名不精确等于 `hsd`。
- 迁移状态不是预期的 42-before / 44-after。
- 接受的 Manifest、头像 hash、备份 hash 或 snapshot hash 不一致。
- 汤俊杰重复检查结果冲突。
- importer 的 plan、dry-run、apply 或 verify 未满足统一计划中的真实结果要求。

上线后若公开成员、OWNER 职务操作、服务健康、媒体、登录或隐私验证失败，只回滚受影响的应用层并按证据判断是否需要数据库处置。前端失败绝不能作为恢复数据库的理由。导入器 rollback 只影响本批头像/荣誉，不得误删汤俊杰，也不得回滚组织职务操作。

## 权限、暂停与恢复规则

- 密码、Cookie、Token、OWNER 凭据和生产密钥不得写入聊天、日志、Git、提示词或报告。需要时要求用户通过安全方式提供或在其终端完成输入，只记录脱敏结果。
- 若历史 `PROJECT_LEAD` 查询返回记录，只报告必要的脱敏标识和待确认项目，不传播多余个人信息。
- 需要以真实任职人员执行可见生产变更时，必须使用明确批准的测试目标或可事务回滚的夹具；不得为了冒烟测试修改真实在任人员。
- 对安全且可恢复的本地修改、测试、生成、审查、精确提交和已在本提示词中明确授权的两个集成分支推送/PR 流程，直接执行。
- 对合并、生产备份、部署、迁移和数据写入，严格以统一计划和当前执行请求是否已授予相应环境权限为准。缺少生产访问能力或必要凭据时，在最近的安全检查点暂停，不得模拟完成。

## 事实与证据记录规范

必须严格区分并分别记录：

- 源分支本地提交
- 集成分支本地提交
- 集成分支推送
- PR 创建
- CI 结果
- 审查结果
- PR 合并
- backend/frontend `main` SHA
- 不可变 Release 构建
- 服务切换与部署
- 数据库迁移
- 汤俊杰创建
- 成员增强 plan / dry-run / apply / verify
- 前端部署
- 浏览器线上验收
- 交接文档更新

任何一项缺少真实证据时，只能报告“未执行”“进行中”“失败”或“无法验证”，不能用相邻阶段的成功替代。例如，本地测试通过不等于 CI 通过，CI 通过不等于已合并，合并不等于已部署，服务启动不等于线上功能验收通过。

## 最终交付格式

只有 Task 1–11 全部完成且验证通过后，才可声明统一发布完成。最终报告必须简洁但包含以下真实证据：

1. 统一后端 PR 地址、合并状态、最终 `main` SHA、不可变 Release 路径。
2. 统一前端 PR 地址、合并状态、最终 `main` SHA、不可变 Release 路径。
3. 两个迁移的精确名称、生产 42 → 44 的状态证据，以及迁移约束验证结果。
4. 历史 `PROJECT_LEAD` 零行证据，或经审核映射与恢复库演练证据。
5. PostgreSQL 备份、MinIO manifest、配置备份、SHA-256、权限和隔离恢复演练结果。
6. 汤俊杰唯一创建结果，以及 Person、Account、成员关系、公开投影和权限边界验证。
7. 成员增强 plan、dry-run、apply、verify 的实际计数、snapshot hash 结果和隐私检查。
8. API、worker、web 的服务状态、WorkingDirectory、端口、readiness、Outbox 和重启情况。
9. 123 名唯一公开成员、27 名核心成员、头像/荣誉、公开隐私与 OWNER 组织职务操作的真实浏览器验收证据。
10. 回滚 Release、备份资产、更新后的交接文档路径，以及旧计划已被取代的记录。

如果尚未完成，只输出当前检查点、已获得证据、明确阻塞项和下一步，不得提前给出“发布完成”结论。

现在开始：先读取统一计划与适用技能，核验四个工作树和两个远程 `main` 的实时状态，然后按 Task 1 执行。
